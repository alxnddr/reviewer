import type { ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { constants as fsConstants } from "node:fs";
import {
  chmod,
  lstat,
  mkdir,
  open,
  realpath,
  rename,
  rm,
  writeFile,
  type FileHandle,
} from "node:fs/promises";
import { constants as osConstants } from "node:os";
import { basename, dirname, join, relative, sep } from "node:path";
import {
  argvOf,
  commandLabel,
  readCommand,
  shellFamily,
  type CommandValueName,
  type CommandVariable,
} from "../../shared/agent-command";
import type {
  CommandCheck,
  CommandRun,
  CommandRunRequest,
  CommandRunResponse,
  CommandRunState,
  CommandStopResponse,
} from "../../shared/agent-command-ipc";
import {
  pullRequestKey,
  pullRequestUrl,
  type PullRequest,
  type PullRequestKey,
} from "../../shared/pull-request";
import { withoutUnshowable } from "../../shared/unshowable";
import { KILL_GRACE_MS, killChild, terminateThenKill } from "../process-group";
import { historyLocation } from "../pull-request/history";
import { isInside, realPath, worktreeLocation } from "../pull-request/worktrees";
import {
  CHECK_EXIT,
  checkScript,
  runScript,
  startShell,
  UNSAFE_PATH_EXIT,
  UNSAFE_PATH_LINE,
  type ScriptFamily,
  type ShellAccount,
} from "./shell";

// Runs the reader's command for a pull request, and the first-word check for the settings row.
// Electron-free, its places and its clock handed in, so it runs under plain node against a scratch
// home (`runner.test.ts`, `fixture.ts`).
//
// **The command is main's, read here.** `run` takes a pull request and values and never a line: it
// reads the line from `command`, which is main's own key (`main/settings.ts`'s `agentCommand`),
// written only after the reader confirmed the exact text in main's dialog (`handlers.ts`), reads
// it with `readCommand`, and runs nothing for a line that reading refuses. The argument list is
// `argvOf`'s, from that reading, the run's values and the reader's home, handed to the login shell
// as arguments of a constant script (`shell.ts`), so no value is ever shell text. Only this file
// may start `shell.ts`'s shell.
//
// **One run per pull request at a time.** The latest run of each pull request is kept for the
// launch, keyed by `pullRequestKey`, and a second press while one is out is refused (`running`):
// the second would overwrite the first's prompt file and output under it, and two agents started
// on one worktree fight over it. Runs for different pull requests overlap freely. Nothing about a
// run persists: a relaunch starts with none.
//
// **The run directory, `<userData>/runs/<owner>/<repo>-<n>/`**, lowercased by the worktree
// layout's rule (`worktreeLocation`), the owner's directory checked with its links resolved to be
// exactly one level inside the runs directory (`history.ts`'s rule), mode 0700. In it `prompt.md`,
// the prompt the window built, written to a temp file made with `wx` and renamed, mode 0600, before
// the shell starts; and `stdout.log` and `stderr.log`, truncated and handed to the shell as its
// output, opened with `O_NOFOLLOW` so a link planted there cannot carry the output elsewhere. All
// three are overwritten by the next run of that pull request. Not in the worktree (an untracked
// file there is the reader's work, and blocks Fetch new commits), not in `~/.rvw` (the CLI's).
//
// **No timeout, and Stop is the reader's.** The program is the reader's, and a slow start (an agent
// session waiting on a server) is not a failure, so nothing here ends a run on a timer: an exit
// listener costs nothing for as long as the app runs. Stop is SIGTERM to the run's process group,
// then SIGKILL after `KILL_GRACE_MS`, the rule `process-group.ts` keeps for every child, called off
// if the shell exits inside the grace.
//
// **Nothing is signalled at quit.** A run's shell is `detached` (its own session and group) and
// `unref`ed, with its output in files and no pipe of ours, so when Reviewer quits it keeps running,
// reparented to launchd, and whatever it started (an agent session, a terminal) was never in
// Reviewer's group. Its job is to start something that outlives the app, so it is the one child
// `process-group.ts`'s quit rule exempts, and it says so. The first-word check is a probe, not a
// run: `stopChecks` stops every one at once, and `index.ts` calls it at quit.
//
// **The last lines.** When a run exits non-zero, the last 8 KiB of `stderr.log`, else of
// `stdout.log`, are scrubbed of what is not text (`withoutUnshowable`), cut to the last five lines
// that hold something and at most 600 characters, and carried on the run as `tail`: the program's
// own words, which the window shows as written. Two lines are the shell's, not the program's, and
// are dropped. bash writes `logout` last when a login shell runs `exit`. And with no terminal, bash
// and sh write `<name>: no job control in this shell`, and dash `reviewer: 0: can't access tty; job
// control turned off` (`reviewer` is the run's `$0`), as the first line of stderr, before any
// startup file runs (measured: zsh and ksh write none); that line is dropped only when it is the
// file's first, which the program, started after it, cannot have written. Anything else, a startup
// file's complaint included, is shown: the filter knows the shell's two sentences, not the reader's.
// A run whose script started nothing because of the PATH (`shell.ts`) ends with exit
// `UNSAFE_PATH_EXIT` and `UNSAFE_PATH_LINE` as stderr's last line, and is reported as that, not as
// an exit with a tail.

/** How much of an output file the tail is read from. */
const TAIL_READ_BYTES = 8 * 1024;
const TAIL_LINES = 5;
const TAIL_MAX = 600;

/** How long a login shell may take to answer the first-word check, as the gh probe's. */
export const CHECK_TIMEOUT_MS = 5_000;

export type CommandRunnerDeps = {
  /** The reader's account: their login shell, home, user and temp directory. */
  account: ShellAccount;
  /** Review Pull Request…'s worktrees directory, unresolved (`index.ts`'s `worktreesDir`). */
  worktreesDir: string;
  /** Where `pr:history` writes a pull request's history, unresolved. */
  historyDir: string;
  /** Where the runs' directories go: `<userData>/runs`. */
  runsDir: string;
  /** The saved command, read at the moment of a run or a check, or null for none. */
  command: () => string | null;
  now: () => Date;
  /** A run's state changed: `index.ts` sends `command:runs-changed`. */
  changed: () => void;
  killGraceMs?: number;
  checkTimeoutMs?: number;
};

export type CommandRunner = {
  run: (request: CommandRunRequest) => Promise<CommandRunResponse>;
  stop: (pr: PullRequest) => CommandStopResponse;
  /** The latest run of each pull request this launch. */
  runs: () => CommandRun[];
  /** Whether the login shell finds the saved command's program. */
  check: () => Promise<CommandCheck>;
  /** Stops every first-word check at once: quit. Runs are left alone. */
  stopChecks: () => void;
};

/** A run while the runner watches it. */
type Watched = {
  run: CommandRun;
  child: ChildProcess | null;
  stopRequested: boolean;
  cancelGrace: (() => void) | null;
};

/** The three files of a run, and the two output files opened for the shell. */
type RunFiles = { promptFile: string; stdoutLog: string; stderrLog: string };
type OpenedOutputs = { stdout: FileHandle; stderr: FileHandle };

/** The first line of stderr each shell writes with no terminal, before anything runs, by the
 * shell's file name; dash puts the run's `$0` in front. */
function preambleLines(shellName: string): readonly string[] {
  return [
    `${shellName}: no job control in this shell`,
    "reviewer: 0: can't access tty; job control turned off",
  ];
}

/** The output tail a window shows: see the header. `fromStart` says the text is the file from its
 * first byte, so a first line that is the shell's preamble can be told apart. */
export function tailOf(text: string, shellName: string, fromStart: boolean): string | null {
  const lines = withoutUnshowable(text).split("\n");
  if (fromStart && preambleLines(shellName).includes(lines[0] ?? "")) {
    lines.shift();
  }
  const kept = lines.filter((line) => line.trim() !== "");
  if (kept.at(-1) === "logout") {
    kept.pop();
  }
  const tail = kept.slice(-TAIL_LINES).join("\n");
  if (tail === "") {
    return null;
  }
  return tail.length > TAIL_MAX ? tail.slice(-TAIL_MAX) : tail;
}

/** The end of a file as text, and whether it is the whole file. */
type FileEnd = { text: string; fromStart: boolean };

/** The last `TAIL_READ_BYTES` of a file, or nothing when it cannot be read. */
async function lastBytes(path: string): Promise<FileEnd> {
  let handle: FileHandle | null = null;
  try {
    handle = await open(path, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW);
    const { size } = await handle.stat();
    const length = Math.min(size, TAIL_READ_BYTES);
    const buffer = Buffer.alloc(length);
    await handle.read(buffer, 0, length, size - length);
    return { text: buffer.toString("utf8"), fromStart: length === size };
  } catch {
    return { text: "", fromStart: true };
  } finally {
    await handle?.close();
  }
}

/** How a run's output ends: the tail the window shows, and whether stderr's last line is the run
 * script's PATH refusal. */
type OutputEnd = { tail: string | null; unsafePath: boolean };

async function readOutputEnd(files: RunFiles, shellName: string): Promise<OutputEnd> {
  const stderr = await lastBytes(files.stderrLog);
  const errors = tailOf(stderr.text, shellName, stderr.fromStart);
  if (errors?.split("\n").at(-1) === UNSAFE_PATH_LINE) {
    return { tail: null, unsafePath: true };
  }
  const stdout = await lastBytes(files.stdoutLog);
  return { tail: errors ?? tailOf(stdout.text, shellName, stdout.fromStart), unsafePath: false };
}

/** The entries of a PATH that are not full paths, as it spells them (`""` for an empty one). */
export function unsafePathEntries(path: string): string[] {
  return path.split(":").filter((entry) => !entry.startsWith("/"));
}

/** The name of the signal a shell's exit code `128 + n` reports, or null when it names none. */
function signalOfExitCode(code: number): string | null {
  const number = code - 128;
  const found = Object.entries(osConstants.signals).find(([, value]) => value === number);
  return found === undefined ? null : found[0];
}

/** How a run ended. Node reports one of the two: an exit code, or the signal that ended the
 * process. A shell that outlived its child's signal reports the child's as `128 + n`; after the
 * reader's Stop that is the Stop, and reads as one. */
function endedState(
  code: number | null,
  signal: NodeJS.Signals | null,
  stopRequested: boolean,
  at: string,
  output: () => Promise<OutputEnd>,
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
  return output().then((end) =>
    code === UNSAFE_PATH_EXIT && end.unsafePath
      ? { kind: "unsafePath", at }
      : { kind: "exited", code, at, tail: end.tail },
  );
}

/** Whether `directory` is exactly `levels` levels inside `root`, both resolved. */
function isLevelsInside(root: string, directory: string, levels: number): boolean {
  return isInside(root, directory) && relative(root, directory).split(sep).length === levels;
}

/** Makes the run's directory and writes its prompt; see the header for the rules. Throws when any
 * of it cannot be done. */
async function prepareRun(runsDir: string, pr: PullRequest, prompt: string): Promise<RunFiles> {
  await mkdir(runsDir, { recursive: true, mode: 0o700 });
  const root = await realpath(runsDir);
  const directory = worktreeLocation(root, pr);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  if (
    !isLevelsInside(root, await realpath(dirname(directory)), 1) ||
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

/** The worktree main made for `pr`, or null. It must resolve to its own path under the resolved
 * worktrees directory, so neither the owner's directory nor the worktree is a link that would
 * start the command somewhere else: the rule Remove worktree and the worktree listing keep
 * (`realPath(path) !== path`, `pull-request/flow.ts`, `pull-request/worktrees.ts`). Review Pull
 * Request… makes both as directories, never as links. */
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

/** The history file `pr:history` last wrote for `pr`, or "" when there is none to hand over. */
async function historyOf(historyDir: string, pr: PullRequest): Promise<string> {
  const root = await realPath(historyDir);
  if (root === null) {
    return "";
  }
  const path = historyLocation(root, pr);
  try {
    return (await lstat(path)).isFile() ? path : "";
  } catch {
    return "";
  }
}

/** The twelve values: one literal, so the compiler holds every name. */
function commandValues(
  request: CommandRunRequest,
  places: { worktree: string; promptFile: string; history: string },
): Record<CommandValueName, string> {
  return {
    worktree: places.worktree,
    prompt_file: places.promptFile,
    prompt: request.prompt,
    title: withoutUnshowable(request.title),
    label: commandLabel(request.pullRequest),
    pr: pullRequestUrl(request.pullRequest),
    base: request.base,
    head: request.head,
    since: request.kind === "reReview" ? request.since : "",
    history: places.history,
    author: withoutUnshowable(request.author ?? ""),
    kind: request.kind === "reReview" ? "re-review" : "review",
  };
}

/** The same values, each under its variable, for the environment: one literal again, so the
 * compiler holds every name on both sides. */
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
  };
}

/** The program a check asks about, `~` read as the home, as `argvOf` reads it for a run. */
function checkedPath(program: string, home: string): string {
  if (program === "~") {
    return home;
  }
  return program.startsWith("~/") ? join(home, program.slice(2)) : program;
}

/** The most of the check's output kept: a PATH, or one path, with room for a startup file's
 * chatter before it. */
const CHECK_OUTPUT_MAX = 64 * 1024;

/** The text a check script wrote between its two NULs (`shell.ts`), or null when it wrote none. */
function checkText(stdout: string): string | null {
  const end = stdout.lastIndexOf("\0");
  if (end <= 0) {
    return null;
  }
  const start = stdout.lastIndexOf("\0", end - 1);
  return start === -1 ? null : stdout.slice(start + 1, end);
}

/** What the check script's exit and output say about `program` (see `shell.ts`'s header), or null
 * while an answer that carries text has not got it yet. Any other exit is "not found". */
export function checkAnswer(
  program: string,
  code: number | null,
  stdout: string,
): CommandCheck | null {
  switch (code) {
    case CHECK_EXIT.found: {
      const path = checkText(stdout);
      return path === null ? null : { kind: "found", program, path };
    }
    case CHECK_EXIT.unsafePath: {
      const path = checkText(stdout);
      if (path === null) {
        return null;
      }
      const entries = unsafePathEntries(path);
      const [first, ...rest] = entries;
      return first === undefined
        ? { kind: "notFound", program }
        : { kind: "unsafePath", program, entries: [first, ...rest] };
    }
    case CHECK_EXIT.alias:
      return { kind: "alias", program };
    case CHECK_EXIT.shell:
      return { kind: "shell", program };
    default:
      return { kind: "notFound", program };
  }
}

/** How the child ended: Node's `exit` event, listened for from the moment of the spawn. A
 * listener attached after an await misses the event of a child that ended during it, and the run
 * then read as running forever, with Review held and Stop aimed at a process long gone: a program
 * that ends at once (`env` answering 127) did, under a full parallel test run, after `started` and
 * the closing of the output handles had yielded (the program-slot test in `runner.test.ts`). */
type Exit = { code: number | null; signal: NodeJS.Signals | null };

function exitOf(child: ChildProcess): Promise<Exit> {
  return new Promise((resolve) => {
    child.once("exit", (code, signal) => resolve({ code, signal }));
  });
}

/** Resolves once the child has started or failed to: Node's `spawn` and `error` events. */
function started(child: ChildProcess): Promise<boolean> {
  return new Promise((resolve) => {
    child.once("spawn", () => resolve(true));
    child.once("error", () => resolve(false));
  });
}

export function createCommandRunner(deps: CommandRunnerDeps): CommandRunner {
  const latest = new Map<PullRequestKey, Watched>();
  /** Pull requests whose run is being prepared: reserved before the first await, so two presses
   * cannot both find the slot free. */
  const preparing = new Set<PullRequestKey>();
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

  const watch = (watched: Watched, exit: Promise<Exit>, files: RunFiles): void => {
    void exit.then(({ code, signal }) => {
      watched.cancelGrace?.();
      watched.child = null;
      void endedState(code, signal, watched.stopRequested, at(), () =>
        readOutputEnd(files, basename(deps.account.shell)),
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
    const pr = request.pullRequest;
    const worktree = await worktreeOf(deps.worktreesDir, pr);
    if (worktree === null) {
      return { ok: false, code: "noWorktree" };
    }
    let files: RunFiles;
    let outputs: OpenedOutputs;
    try {
      files = await prepareRun(deps.runsDir, pr, request.prompt);
      outputs = await openOutputs(files);
    } catch (error) {
      console.error("The prompt file for the reader's command could not be written:", error);
      return { ok: false, code: "promptNotWritten" };
    }
    const values = commandValues(request, {
      worktree,
      promptFile: files.promptFile,
      history: await historyOf(deps.historyDir, pr),
    });
    const watched: Watched = {
      run: {
        pullRequest: pr,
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
        values: {
          kind: "run",
          argv: argvOf(reading.line, values, deps.account.home),
          values: asVariables(values),
        },
        cwd: worktree,
        stdout: outputs.stdout.fd,
        stderr: outputs.stderr.fd,
      });
    } catch (error) {
      console.error("The reader's login shell could not be started:", error);
    }
    // Both listened for before the first await (`exitOf` says why).
    const exit = child === null ? null : exitOf(child);
    const running = child !== null && (await started(child));
    // The child holds its own copies of the descriptors; these are ours, and nothing reads them.
    await Promise.all([outputs.stdout.close(), outputs.stderr.close()]);
    if (child === null || exit === null || !running) {
      watched.run = { ...watched.run, state: { kind: "didNotStart" } };
    } else {
      watched.child = child;
      // Not waited on by this process: the run outlives the app if it needs to.
      child.unref();
      watch(watched, exit, files);
    }
    latest.set(pullRequestKey(pr), watched);
    deps.changed();
    return { ok: true, run: watched.run };
  };

  const probe = (program: string, checkFamily: ScriptFamily): Promise<CommandCheck> =>
    new Promise<CommandCheck>((resolve) => {
      const expanded = checkedPath(program, deps.account.home);
      let child: ChildProcess;
      try {
        child = startShell({
          account: deps.account,
          script: checkScript(checkFamily),
          values: { kind: "check", program: expanded },
          cwd: deps.account.home,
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
      const answer = (check: CommandCheck): void => {
        if (!answered) {
          answered = true;
          clearTimeout(timer);
          resolve(check);
        }
      };
      // Answered once the exit is known and, for the two answers that carry text, the text is out:
      // a daemon a startup file started may hold stdout open long after the shell is done, so
      // waiting for the pipe to close would turn a found program into no answer.
      const tryAnswer = (closed: boolean): void => {
        if (exitCode === undefined) {
          return;
        }
        const check = checkAnswer(program, exitCode, Buffer.concat(chunks).toString("utf8"));
        if (check !== null) {
          answer(check);
        } else if (closed) {
          answer({ kind: "noAnswer" });
        }
      };
      // Quit: no grace, nothing waits for it.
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
      const key = pullRequestKey(request.pullRequest);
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
    stop: (pr) => {
      const watched = latest.get(pullRequestKey(pr));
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
        ? probe(reading.program, family)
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
