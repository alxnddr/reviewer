import type { ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { constants as fsConstants } from "node:fs";
import {
  access,
  chmod,
  lstat,
  mkdir,
  open,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
  type FileHandle,
} from "node:fs/promises";
import { constants as osConstants } from "node:os";
import { basename, dirname, join, relative, sep } from "node:path";
import {
  argvOf,
  branchCommandLabel,
  commandLabel,
  programOf,
  shellFamily,
  type CommandValueName,
  type CommandVariable,
} from "../../shared/agent-command";
import { readCommand } from "../../shared/agent-command-read";
import {
  commandTargetKey,
  ENV_REASON_MAX,
  ShellMeaning,
  type CommandCheck,
  type CommandRun,
  type CommandRunRequest,
  type CommandRunResponse,
  type CommandRunState,
  type CommandStopResponse,
  type CommandTarget,
  type EnvExit,
  type UnsafePathEntry,
} from "../../shared/agent-command-ipc";
import type { BranchName } from "../../shared/git";
import { pullRequestUrl, type PullRequest } from "../../shared/pull-request";
import { withoutUnshowable } from "../../shared/unshowable";
import { KILL_GRACE_MS, killChild, terminateThenKill } from "../process-group";
import { branchHistoryLocation, branchLocation } from "../local-branches/locations";
import { historyLocation } from "../pull-request/history";
import { isInside, realPath } from "../paths";
import { worktreeLocation } from "../pull-request/worktrees";
import { lookUp, searchesPath, type ExecAnswer } from "./program-lookup";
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
const TAIL_LINES = 5;
const TAIL_MAX = 600;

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

type RunFiles = { promptFile: string; stdoutLog: string; stderrLog: string };
type OpenedOutputs = { stdout: FileHandle; stderr: FileHandle };

export function tailOf(text: string): string | null {
  const kept = withoutUnshowable(text)
    .split("\n")
    .filter((line) => line.trim() !== "");
  const tail = kept.slice(-TAIL_LINES).join("\n");
  if (tail === "") {
    return null;
  }
  return tail.length > TAIL_MAX ? tail.slice(-TAIL_MAX) : tail;
}

type RunOutput = { started: boolean; text: string };

const MARKER = Buffer.from(`${PROGRAM_STARTS_LINE}\n`, "utf8");

export function outputStart(head: Buffer, size: number): { started: boolean; start: number } {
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

type OutputEnd =
  | { kind: "tail"; tail: string | null }
  | { kind: "unsafePath"; path: string | null }
  | { kind: "envStartedNothing"; code: EnvExit; reason: string };

const ENV_NOT_FOUND = 127;
const ENV_CANNOT_START = 126;

export function envRefusal(stderr: string, program: string): string | null {
  const body = stderr.endsWith("\n") ? stderr.slice(0, -1) : stderr;
  const last = body.slice(body.lastIndexOf("\n") + 1);
  const opening = `env: ${program}: `;
  if (!last.startsWith(opening)) {
    return null;
  }
  const reason = withoutUnshowable(last.slice(opening.length)).slice(0, ENV_REASON_MAX);
  return reason === "" ? null : reason;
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

export function unsafePathEntries(path: string, worktree: string | null): UnsafePathEntry[] {
  return path.split(":").flatMap((entry): UnsafePathEntry[] => {
    if (!entry.startsWith("/")) {
      return [{ entry, why: "notFull" }];
    }
    const inside = worktree !== null && (entry === worktree || entry.startsWith(`${worktree}/`));
    return inside ? [{ entry, why: "inWorktree" }] : [];
  });
}

function signalOfExitCode(code: number): string | null {
  const number = code - 128;
  const found = Object.entries(osConstants.signals).find(([, value]) => value === number);
  return found === undefined ? null : found[0];
}

function endedState(
  code: number | null,
  signal: NodeJS.Signals | null,
  stopRequested: boolean,
  at: string,
  output: (code: number) => Promise<OutputEnd>,
  worktree: string,
): Promise<CommandRunState> {
  if (code === null) {
    return Promise.resolve({
      kind: "signalled",
      signal: signal ?? "unknown",
      byReader: stopRequested,
      at,
    });
  }
  const reported = stopRequested ? signalOfExitCode(code) : null;
  if (reported !== null) {
    return Promise.resolve({ kind: "signalled", signal: reported, byReader: true, at });
  }
  if (code === 0) {
    return Promise.resolve({ kind: "exited", code, at, tail: null });
  }
  return output(code).then((end): CommandRunState => {
    switch (end.kind) {
      case "unsafePath":
        return {
          kind: "unsafePath",
          at,
          entries: end.path === null ? [] : unsafePathEntries(end.path, worktree),
        };
      case "envStartedNothing":
        return { kind: "envStartedNothing", code: end.code, reason: end.reason, at };
      case "tail":
        return { kind: "exited", code, at, tail: end.tail };
    }
  });
}

function isLevelsInside(root: string, directory: string, levels: number): boolean {
  return isInside(root, directory) && relative(root, directory).split(sep).length === levels;
}

function targetLocation(root: string, target: CommandTarget): { path: string; levels: number } {
  switch (target.kind) {
    case "pullRequest":
      return { path: worktreeLocation(root, target.pullRequest), levels: 2 };
    case "branch":
      return { path: branchLocation(root, target.repo, target.branch), levels: 3 };
  }
}

async function prepareRun(
  runsDir: string,
  target: CommandTarget,
  prompt: string,
): Promise<RunFiles> {
  await mkdir(runsDir, { recursive: true, mode: 0o700 });
  const root = await realpath(runsDir);
  const { path: directory, levels } = targetLocation(root, target);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  if (
    !isLevelsInside(root, await realpath(dirname(directory)), levels - 1) ||
    (await realpath(directory)) !== directory
  ) {
    throw new Error(`Refusing a run directory outside ${root}: ${directory}`);
  }
  await chmod(directory, 0o700);
  const files: RunFiles = {
    promptFile: join(directory, "prompt.md"),
    stdoutLog: join(directory, "stdout.log"),
    stderrLog: join(directory, "stderr.log"),
  };
  const temp = join(directory, `.${randomUUID()}.tmp`);
  try {
    await writeFile(temp, prompt, { encoding: "utf8", flag: "wx", mode: 0o600 });
    await rename(temp, files.promptFile);
  } catch (error) {
    await rm(temp, { force: true }).catch(() => {});
    throw error;
  }
  return files;
}

const OUTPUT_FLAGS =
  fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_TRUNC | fsConstants.O_NOFOLLOW;

async function openOutputs(files: RunFiles): Promise<OpenedOutputs> {
  const stdout = await open(files.stdoutLog, OUTPUT_FLAGS, 0o600);
  try {
    return { stdout, stderr: await open(files.stderrLog, OUTPUT_FLAGS, 0o600) };
  } catch (error) {
    await stdout.close();
    throw error;
  }
}

async function worktreeOf(worktreesDir: string, pr: PullRequest): Promise<string | null> {
  const root = await realPath(worktreesDir);
  if (root === null) {
    return null;
  }
  const path = worktreeLocation(root, pr);
  if ((await realPath(path)) !== path) {
    return null;
  }
  try {
    return (await lstat(path)).isDirectory() ? path : null;
  } catch {
    return null;
  }
}

async function branchCheckoutOf(
  deps: CommandRunnerDeps,
  repo: string,
  branch: BranchName,
): Promise<string | null> {
  const path = await deps.branchCheckout(repo, branch);
  if (path === null || (await realPath(path)) !== path) {
    return null;
  }
  try {
    return (await lstat(path)).isDirectory() ? path : null;
  } catch {
    return null;
  }
}

async function historyOf(historyDir: string, target: CommandTarget): Promise<string> {
  const root = await realPath(historyDir);
  if (root === null) {
    return "";
  }
  const path =
    target.kind === "pullRequest"
      ? historyLocation(root, target.pullRequest)
      : branchHistoryLocation(root, target.repo, target.branch);
  try {
    return (await lstat(path)).isFile() ? path : "";
  } catch {
    return "";
  }
}

function targetValues(
  target: CommandTarget,
): Pick<Record<CommandValueName, string>, "label" | "pr"> {
  switch (target.kind) {
    case "pullRequest":
      return {
        label: commandLabel(target.pullRequest),
        pr: pullRequestUrl(target.pullRequest),
      };
    case "branch":
      return { label: branchCommandLabel(basename(target.repo), target.branch), pr: "" };
  }
}

function commandValues(
  request: CommandRunRequest,
  places: { worktree: string; promptFile: string; history: string },
): Record<CommandValueName, string> {
  return {
    worktree: places.worktree,
    prompt_file: places.promptFile,
    prompt: request.prompt,
    title: withoutUnshowable(request.title),
    ...targetValues(request.target),
    base: request.base,
    head: request.head,
    since: request.kind === "reReview" ? request.since : "",
    history: places.history,
    author: withoutUnshowable(request.author ?? ""),
    kind: request.kind === "reReview" ? "re-review" : "review",
    focus: request.focus,
  };
}

function asVariables(values: Record<CommandValueName, string>): Record<CommandVariable, string> {
  return {
    REVIEWER_WORKTREE: values.worktree,
    REVIEWER_PROMPT_FILE: values.prompt_file,
    REVIEWER_PROMPT: values.prompt,
    REVIEWER_TITLE: values.title,
    REVIEWER_LABEL: values.label,
    REVIEWER_PR: values.pr,
    REVIEWER_BASE: values.base,
    REVIEWER_HEAD: values.head,
    REVIEWER_SINCE: values.since,
    REVIEWER_HISTORY: values.history,
    REVIEWER_AUTHOR: values.author,
    REVIEWER_KIND: values.kind,
    REVIEWER_FOCUS: values.focus,
  };
}

const ARG_MAX = 1024 * 1024;
const CHECK_OUTPUT_MAX = ARG_MAX + 64 * 1024;

type CheckOutput = { path: string; shellMeaning: ShellMeaning | null };

export function checkOutputOf(stdout: string): CheckOutput | null {
  const third = stdout.lastIndexOf("\u0000");
  const second = third <= 0 ? -1 : stdout.lastIndexOf("\u0000", third - 1);
  const first = second <= 0 ? -1 : stdout.lastIndexOf("\u0000", second - 1);
  if (first === -1) {
    return null;
  }
  const meaning = ShellMeaning.safeParse(stdout.slice(second + 1, third));
  return {
    path: stdout.slice(first + 1, second),
    shellMeaning: meaning.success ? meaning.data : null,
  };
}

async function fileAnswer(path: string): Promise<ExecAnswer> {
  let isFile: boolean;
  try {
    const info = await stat(path);
    if (info.isDirectory()) {
      return { kind: "cannotStart", why: "folder" };
    }
    isFile = info.isFile();
  } catch {
    return { kind: "absent" };
  }
  try {
    await access(path, fsConstants.X_OK);
  } catch {
    return { kind: "cannotStart", why: "notExecutable" };
  }
  return isFile ? { kind: "starts" } : { kind: "cannotStart", why: "notExecutable" };
}

const SHEBANG_READ = 512;

async function interpreterOf(path: string): Promise<string | null> {
  let handle: FileHandle | null = null;
  try {
    handle = await open(path, fsConstants.O_RDONLY);
    const buffer = Buffer.alloc(SHEBANG_READ);
    const { bytesRead } = await handle.read(buffer, 0, SHEBANG_READ, 0);
    const head = buffer.subarray(0, bytesRead).toString("latin1");
    if (!head.startsWith("#!")) {
      return null;
    }
    const line = head.slice(2).split("\n")[0] ?? "";
    const interpreter = line.replace(/^[ \t]+/u, "").split(/[ \t]/u)[0] ?? "";
    return interpreter === "" ? null : interpreter;
  } catch {
    return null;
  } finally {
    await handle?.close();
  }
}

async function execAnswer(candidate: string): Promise<ExecAnswer> {
  const own = await fileAnswer(candidate);
  const interpreter = own.kind === "starts" ? await interpreterOf(candidate) : null;
  if (interpreter === null) {
    return own;
  }
  const runs = await fileAnswer(interpreter);
  switch (runs.kind) {
    case "starts":
      return runs;
    case "absent":
      return { kind: "cannotStart", why: "interpreterMissing" };
    case "cannotStart":
      return { kind: "cannotStart", why: "interpreterUnusable" };
  }
}

export async function checkFrom(
  program: string,
  expanded: string,
  output: CheckOutput,
  answer: (candidate: string) => Promise<ExecAnswer>,
): Promise<CommandCheck> {
  const [first, ...rest] = unsafePathEntries(output.path, null);
  if (first !== undefined) {
    return { kind: "unsafePath", program, entries: [first, ...rest] };
  }
  const searched = searchesPath(expanded);
  const shellMeaning = searched ? output.shellMeaning : null;
  const lookup = await lookUp(expanded, output.path, answer);
  switch (lookup.kind) {
    case "found":
      return { kind: "found", program, path: lookup.path, shellMeaning };
    case "notFound":
      return { kind: "notFound", program, searched, shellMeaning, passedOver: lookup.passedOver };
  }
}

type Exit = { code: number | null; signal: NodeJS.Signals | null };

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

export function createCommandRunner(deps: CommandRunnerDeps): CommandRunner {
  const latest = new Map<string, Watched>();
  const preparing = new Set<string>();
  const checks = new Set<() => void>();
  const family = shellFamily(deps.account.shell);
  const grace = deps.killGraceMs ?? KILL_GRACE_MS;
  const at = (): string => deps.now().toISOString();

  const isOut = (watched: Watched | undefined): boolean =>
    watched?.run.state.kind === "running" || watched?.run.state.kind === "stopping";

  const settle = (watched: Watched, state: CommandRunState): void => {
    watched.run = { ...watched.run, state };
    deps.changed();
  };

  const watch = (
    watched: Watched,
    exit: Promise<Exit>,
    files: RunFiles,
    worktree: string,
    program: string,
  ): void => {
    void exit.then(({ code, signal }) => {
      watched.cancelGrace?.();
      watched.child = null;
      void endedState(
        code,
        signal,
        watched.stopRequested,
        at(),
        (exitCode) => readOutputEnd(files, exitCode, program),
        worktree,
      ).then((state) => settle(watched, state));
    });
  };

  const start = async (
    command: string,
    request: CommandRunRequest,
  ): Promise<CommandRunResponse> => {
    if (family === "unsupported") {
      return { ok: false, code: "shellUnsupported" };
    }
    const reading = readCommand(command);
    if (reading.kind !== "accepted") {
      return { ok: false, code: "noCommand" };
    }
    const target = request.target;
    const worktree =
      target.kind === "pullRequest"
        ? await worktreeOf(deps.worktreesDir, target.pullRequest)
        : await branchCheckoutOf(deps, target.repo, target.branch);
    if (worktree === null) {
      return { ok: false, code: "noWorktree" };
    }
    let files: RunFiles;
    let outputs: OpenedOutputs;
    try {
      files = await prepareRun(deps.runsDir, target, request.prompt);
      outputs = await openOutputs(files);
    } catch (error) {
      console.error("The prompt file for the reader's command could not be written:", error);
      return { ok: false, code: "promptNotWritten" };
    }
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
        startedAt: at(),
        state: { kind: "running" },
      },
      child: null,
      stopRequested: false,
      cancelGrace: null,
    };
    let child: ChildProcess | null = null;
    try {
      child = startShell({
        account: deps.account,
        script: runScript(family),
        values: { kind: "run", argv, values: asVariables(values) },
        stdout: outputs.stdout.fd,
        stderr: outputs.stderr.fd,
      });
    } catch (error) {
      console.error("The reader's login shell could not be started:", error);
    }
    const exit = child === null ? null : exitOf(child);
    const running = child !== null && (await started(child));
    await Promise.all([outputs.stdout.close(), outputs.stderr.close()]);
    if (child === null || exit === null || !running) {
      watched.run = { ...watched.run, state: { kind: "didNotStart" } };
    } else {
      watched.child = child;
      child.unref();
      watch(watched, exit, files, worktree, argv[0]);
    }
    latest.set(commandTargetKey(target), watched);
    deps.changed();
    return { ok: true, run: watched.run };
  };

  const probe = (
    program: string,
    expanded: string,
    checkFamily: ScriptFamily,
  ): Promise<CommandCheck> =>
    new Promise<CommandCheck>((resolve) => {
      let child: ChildProcess;
      try {
        child = startShell({
          account: deps.account,
          script: checkScript(checkFamily),
          values: { kind: "check", program: expanded },
          stdout: "pipe",
          stderr: "ignore",
        });
      } catch {
        resolve({ kind: "noAnswer" });
        return;
      }
      const running = child;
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
          answer(checkFrom(program, expanded, output, execAnswer));
        } else if (closed) {
          answer({ kind: "noAnswer" });
        }
      };
      const stopNow = (): void => {
        cancelGrace?.();
        kill("SIGKILL");
        answer({ kind: "noAnswer" });
      };
      checks.add(stopNow);
      const timer = setTimeout(() => {
        cancelGrace = terminateThenKill(kill, grace);
        answer({ kind: "noAnswer" });
      }, deps.checkTimeoutMs ?? CHECK_TIMEOUT_MS);
      running.stdout?.on("data", (chunk: Buffer) => {
        bytes += chunk.length;
        if (bytes <= CHECK_OUTPUT_MAX) {
          chunks.push(chunk);
        }
        tryAnswer(false);
      });
      running.once("error", () => {
        checks.delete(stopNow);
        answer({ kind: "noAnswer" });
      });
      running.once("exit", (code) => {
        cancelGrace?.();
        checks.delete(stopNow);
        exitCode = code;
        tryAnswer(false);
      });
      running.once("close", () => tryAnswer(true));
    });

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
      settle(watched, { kind: "stopping" });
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
      return reading.kind === "accepted"
        ? probe(reading.program, programOf(reading.line, deps.account.home), family)
        : Promise.resolve({ kind: "notChecked" });
    },
    stopChecks: () => {
      for (const stop of checks) {
        stop();
      }
      checks.clear();
    },
  };
}
