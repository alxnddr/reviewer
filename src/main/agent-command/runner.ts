import type { ChildProcess } from "node:child_process";
import { constants as fsConstants } from "node:fs";
import { open, type FileHandle } from "node:fs/promises";
import { argvOf, programOf, shellFamily } from "../../shared/agent-command";
import { readCommand } from "../../shared/agent-command-read";
import {
  commandTargetKey,
  type CommandCheck,
  type CommandRun,
  type CommandRunRequest,
  type CommandRunResponse,
  type CommandRunState,
  type CommandStopResponse,
  type CommandTarget,
} from "../../shared/agent-command-ipc";
import type { BranchName } from "../../shared/git";
import { KILL_GRACE_MS, killChild, terminateThenKill } from "../process-group";
import { checkFrom, checkOutputOf, execAnswer, type CheckRequest } from "./exec-answer";
import {
  historyOf,
  runFiles,
  workingDirectory,
  type OpenedOutputs,
  type RunFiles,
} from "./run-files";
import {
  endedState,
  ENV_CANNOT_START,
  ENV_NOT_FOUND,
  envRefusal,
  tailOf,
  type Exit,
  type OutputEnd,
} from "./run-output";
import { asVariables, commandValues } from "./run-values";
import {
  checkScript,
  PROGRAM_STARTS_LINE,
  runScript,
  startShell,
  UNSAFE_PATH_EXIT,
  UNSAFE_PATH_LINE,
  type ScriptFamily,
  type ShellAccount,
} from "./shell";

const TAIL_READ_BYTES = 8 * 1024;
const MARKER_SEARCH_BYTES = 64 * 1024;
const ARG_MAX = 1024 * 1024;
const CHECK_OUTPUT_MAX = ARG_MAX + 64 * 1024;

export const CHECK_TIMEOUT_MS = 5_000;

export type CommandRunnerDeps = {
  account: ShellAccount;
  worktreesDir: string;
  historyDir: string;
  runsDir: string;
  branchCheckout: (repo: string, branch: BranchName) => Promise<string | null>;
  command: () => string | null;
  now: () => Date;
  changed: () => void;
  killGraceMs?: number;
  checkTimeoutMs?: number;
};

export type CommandRunner = {
  run: (request: CommandRunRequest) => Promise<CommandRunResponse>;
  stop: (target: CommandTarget) => CommandStopResponse;
  runs: () => CommandRun[];
  check: () => Promise<CommandCheck>;
  stopChecks: () => void;
};

type Watched = {
  run: CommandRun;
  child: ChildProcess | null;
  stopRequested: boolean;
  cancelGrace: (() => void) | null;
};

type RunnerContext = {
  deps: CommandRunnerDeps;
  family: ScriptFamily;
  grace: number;
  checks: Set<() => void>;
  at: () => string;
};

type RunOutput = { started: boolean; text: string };

type OutputStart = { started: boolean; start: number };

type Launched = { child: ChildProcess; exit: Promise<Exit> } | null;

const MARKER = Buffer.from(`${PROGRAM_STARTS_LINE}\n`, "utf8");

export function outputStart(head: Buffer, size: number): OutputStart {
  const marker = head.indexOf(MARKER);
  const after = marker === -1 ? 0 : marker + MARKER.length;
  return { started: marker !== -1, start: Math.max(after, size - TAIL_READ_BYTES) };
}

async function readRunOutput(path: string): Promise<RunOutput> {
  let handle: FileHandle | null = null;
  try {
    handle = await open(path, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW);
    const { size } = await handle.stat();
    const head = Buffer.alloc(Math.min(size, MARKER_SEARCH_BYTES));
    await handle.read(head, 0, head.length, 0);
    const from = outputStart(head, size);
    const text = Buffer.alloc(size - from.start);
    await handle.read(text, 0, text.length, from.start);
    return { started: from.started, text: text.toString("utf8") };
  } catch {
    return { started: false, text: "" };
  } finally {
    await handle?.close();
  }
}

export function refusedPath(stderr: string): string | null {
  const opening = `${UNSAFE_PATH_LINE}\n\u0000`;
  const at = stderr.lastIndexOf(opening);
  if (at === -1) {
    return null;
  }
  const start = at + opening.length;
  const end = stderr.indexOf("\u0000", start);
  return end === -1 ? null : stderr.slice(start, end);
}

async function readOutputEnd(files: RunFiles, code: number, program: string): Promise<OutputEnd> {
  const stderr = await readRunOutput(files.stderrLog);
  if (code === UNSAFE_PATH_EXIT && !stderr.started && stderr.text.includes(UNSAFE_PATH_LINE)) {
    return { kind: "unsafePath", path: refusedPath(stderr.text) };
  }
  if (code === ENV_NOT_FOUND || code === ENV_CANNOT_START) {
    const reason = envRefusal(stderr.text, program);
    if (reason !== null) {
      return { kind: "envStartedNothing", code, reason };
    }
  }
  const errors = tailOf(stderr.text);
  if (errors !== null) {
    return { kind: "tail", tail: errors };
  }
  return { kind: "tail", tail: tailOf((await readRunOutput(files.stdoutLog)).text) };
}

function exitOf(child: ChildProcess): Promise<Exit> {
  return new Promise((resolve) => {
    child.once("exit", (code, signal) => resolve({ code, signal }));
  });
}

function started(child: ChildProcess): Promise<boolean> {
  return new Promise((resolve) => {
    child.once("spawn", () => resolve(true));
    child.once("error", () => resolve(false));
  });
}

function settle(context: RunnerContext, watched: Watched, state: CommandRunState): void {
  watched.run = { ...watched.run, state };
  context.deps.changed();
}

function launch(
  context: RunnerContext,
  argv: ReturnType<typeof argvOf>,
  values: ReturnType<typeof commandValues>,
  outputs: OpenedOutputs,
): Launched {
  try {
    const child = startShell({
      account: context.deps.account,
      script: runScript(context.family),
      values: { kind: "run", argv, values: asVariables(values) },
      stdout: outputs.stdout.fd,
      stderr: outputs.stderr.fd,
    });
    return { child, exit: exitOf(child) };
  } catch (error) {
    console.error("The reader's login shell could not be started:", error);
    return null;
  }
}

function watchExit(context: RunnerContext, watched: Watched, ending: WatchedEnding): void {
  void ending.exit.then(async (exit) => {
    watched.cancelGrace?.();
    watched.child = null;
    const state = await endedState(exit, {
      stopRequested: watched.stopRequested,
      at: context.at(),
      worktree: ending.worktree,
      output: (code) => readOutputEnd(ending.files, code, ending.program),
    });
    settle(context, watched, state);
  });
}

type WatchedEnding = { exit: Promise<Exit>; files: RunFiles; worktree: string; program: string };

async function startRun(
  context: RunnerContext,
  command: string,
  request: CommandRunRequest,
): Promise<Watched | CommandRunResponse> {
  const { deps } = context;
  const reading = readCommand(command);
  if (reading.kind !== "accepted") {
    return { ok: false, code: "noCommand" };
  }
  const { target } = request;
  const worktree = await workingDirectory(deps, target);
  if (worktree === null) {
    return { ok: false, code: "noWorktree" };
  }
  const prepared = await runFiles(deps, request);
  if (prepared === null) {
    return { ok: false, code: "promptNotWritten" };
  }
  const { files, outputs } = prepared;
  const values = commandValues(request, {
    worktree,
    promptFile: files.promptFile,
    history: await historyOf(deps.historyDir, target),
  });
  const argv = argvOf(reading.line, values, deps.account.home);
  const watched: Watched = {
    run: {
      target,
      program: reading.program,
      shell: deps.account.shell,
      startedAt: context.at(),
      state: { kind: "running" },
    },
    child: null,
    stopRequested: false,
    cancelGrace: null,
  };
  const launched = launch(context, argv, values, outputs);
  const running = launched !== null && (await started(launched.child));
  await Promise.all([outputs.stdout.close(), outputs.stderr.close()]);
  if (launched === null || !running) {
    watched.run = { ...watched.run, state: { kind: "didNotStart" } };
    return watched;
  }
  watched.child = launched.child;
  launched.child.unref();
  watchExit(context, watched, { exit: launched.exit, files, worktree, program: argv[0] });
  return watched;
}

function startCheck(context: RunnerContext, expanded: string): ChildProcess | null {
  try {
    return startShell({
      account: context.deps.account,
      script: checkScript(context.family),
      values: { kind: "check", program: expanded },
      stdout: "pipe",
      stderr: "ignore",
    });
  } catch {
    return null;
  }
}

function probeCommand(context: RunnerContext, request: CheckRequest): Promise<CommandCheck> {
  return new Promise<CommandCheck>((resolve) => {
    const running = startCheck(context, request.expanded);
    if (running === null) {
      resolve({ kind: "noAnswer" });
      return;
    }
    const kill = (signal: NodeJS.Signals): void => killChild(running, signal, true);
    let cancelGrace: (() => void) | null = null;
    let answered = false;
    let exitCode: number | null | undefined;
    const chunks: Buffer[] = [];
    let bytes = 0;
    const answer = (check: CommandCheck | Promise<CommandCheck>): void => {
      if (!answered) {
        answered = true;
        clearTimeout(timer);
        resolve(check);
      }
    };
    const tryAnswer = (closed: boolean): void => {
      if (exitCode === undefined) {
        return;
      }
      const output = checkOutputOf(Buffer.concat(chunks).toString("utf8"));
      if (output !== null) {
        answer(checkFrom(request, output, execAnswer));
      } else if (closed) {
        answer({ kind: "noAnswer" });
      }
    };
    const stopNow = (): void => {
      cancelGrace?.();
      kill("SIGKILL");
      answer({ kind: "noAnswer" });
    };
    context.checks.add(stopNow);
    const timer = setTimeout(() => {
      cancelGrace = terminateThenKill(kill, context.grace);
      answer({ kind: "noAnswer" });
    }, context.deps.checkTimeoutMs ?? CHECK_TIMEOUT_MS);
    running.stdout?.on("data", (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes <= CHECK_OUTPUT_MAX) {
        chunks.push(chunk);
      }
      tryAnswer(false);
    });
    running.once("error", () => {
      context.checks.delete(stopNow);
      answer({ kind: "noAnswer" });
    });
    running.once("exit", (code) => {
      cancelGrace?.();
      context.checks.delete(stopNow);
      exitCode = code;
      tryAnswer(false);
    });
    running.once("close", () => tryAnswer(true));
  });
}

function isOut(watched: Watched | undefined): boolean {
  return watched?.run.state.kind === "running" || watched?.run.state.kind === "stopping";
}

export function createCommandRunner(deps: CommandRunnerDeps): CommandRunner {
  const latest = new Map<string, Watched>();
  const preparing = new Set<string>();
  const checks = new Set<() => void>();
  const family = shellFamily(deps.account.shell);
  const grace = deps.killGraceMs ?? KILL_GRACE_MS;
  const at = (): string => deps.now().toISOString();

  const start = async (
    command: string,
    request: CommandRunRequest,
  ): Promise<CommandRunResponse> => {
    if (family === "unsupported") {
      return { ok: false, code: "shellUnsupported" };
    }
    const outcome = await startRun({ deps, family, grace, checks, at }, command, request);
    if ("ok" in outcome) {
      return outcome;
    }
    latest.set(commandTargetKey(request.target), outcome);
    deps.changed();
    return { ok: true, run: outcome.run };
  };

  return {
    run: async (request) => {
      const command = deps.command();
      if (command === null) {
        return { ok: false, code: "noCommand" };
      }
      const key = commandTargetKey(request.target);
      if (preparing.has(key) || isOut(latest.get(key))) {
        return { ok: false, code: "running" };
      }
      preparing.add(key);
      try {
        return await start(command, request);
      } finally {
        preparing.delete(key);
      }
    },
    stop: (target) => {
      const watched = latest.get(commandTargetKey(target));
      if (watched?.run.state.kind === "stopping") {
        return { ok: true };
      }
      const child = watched?.child ?? null;
      if (watched === undefined || child === null || watched.run.state.kind !== "running") {
        return { ok: false, code: "notRunning" };
      }
      watched.stopRequested = true;
      watched.run = { ...watched.run, state: { kind: "stopping" } };
      deps.changed();
      watched.cancelGrace = terminateThenKill((signal) => killChild(child, signal, true), grace);
      return { ok: true };
    },
    runs: () => [...latest.values()].map((watched) => watched.run),
    check: () => {
      const command = deps.command();
      if (command === null || family === "unsupported") {
        return Promise.resolve({ kind: "notChecked" });
      }
      const reading = readCommand(command);
      if (reading.kind !== "accepted") {
        return Promise.resolve({ kind: "notChecked" });
      }
      const expanded = programOf(reading.line, deps.account.home);
      return probeCommand(
        { deps, family, grace, checks, at },
        { program: reading.program, expanded },
      );
    },
    stopChecks: () => {
      for (const stop of checks) {
        stop();
      }
      checks.clear();
    },
  };
}
