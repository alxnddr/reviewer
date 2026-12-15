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
  readCommand,
  shellFamily,
  type CommandValueName,
  type CommandVariable,
} from "../../shared/agent-command";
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
import { isInside, realPath, worktreeLocation } from "../pull-request/worktrees";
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
// **The last lines.** When a run exits non-zero, what the program wrote to `stderr.log`, else to
// `stdout.log`, is scrubbed of what is not text (`withoutUnshowable`), cut to the last five lines
// that hold something and at most 600 characters, and carried on the run as `tail`: the program's
// own words, which the window shows as written. What the program wrote is what follows the run
// script's `PROGRAM_STARTS_LINE` in the file (`shell.ts`), found in the file's first
// `MARKER_SEARCH_BYTES`; so nothing of the shell's is shown (dash's job-control line, a startup
// file's chatter) and nothing of the program's is dropped, which a filter of the shell's known
// lines, the shape this replaced, did to a program whose first line matched one. A startup file
// that writes more than `MARKER_SEARCH_BYTES` before the line hides it, and the tail is then the
// end of the file, the startup file's last lines with the program's: the reader's own file's doing,
// left as it is. With no such line
// the program never started, and the file is the shell's own account of why, shown as it is. A
// run whose script started nothing because of the PATH ends with exit `UNSAFE_PATH_EXIT`,
// `UNSAFE_PATH_LINE` and its PATH between two NULs before any such line, and is reported as that,
// with the folders named, not as an exit with a tail.
//
// **`env` starting nothing is told apart here, not in the window.** When `env` cannot start the
// program it writes one line, `env: <program>: <reason>`, naming the word it was handed, and exits
// 127 (no file of that name) or 126 (any other reason: a folder, a file that is not executable,
// `Not a directory`, `File name too long`, a binary for another CPU). The run reads the last line
// of stderr whole and compares it with the run's own first argument, `argvOf`'s, exactly
// (`envRefusal`), and reports `envStartedNothing` with `env`'s reason. The window once decided it
// from the tail, which is cut to `TAIL_MAX` characters, so a program path of a few hundred
// characters lost `env: ` and read as the program's own exit, and only two reasons were known. A
// program of the reader's that prints that exact line about itself as its last and exits 126 or
// 127 reads as not started: that is the reader's own program's doing.

/** How much of an output file the tail is read from. */
const TAIL_READ_BYTES = 8 * 1024;
/** How far into an output file the run script's line is looked for: past what a startup file
 * writes before it. */
const MARKER_SEARCH_BYTES = 64 * 1024;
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
  /** The working tree one of the reader's branches is reviewed in, or null when the repository
   * is not one the projects scan found or the branch has none (`local-branches/prepare.ts`). */
  branchCheckout: (repo: string, branch: BranchName) => Promise<string | null>;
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
  stop: (target: CommandTarget) => CommandStopResponse;
  /** The latest run of each target this launch. */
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

/** The last lines a window shows of some output: see the header. */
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

/** One output file of a run, as far as the tail needs it: whether the run script's line is in it
 * (the program started), and the end of the file, from after that line when it is. */
type RunOutput = { started: boolean; text: string };

const MARKER = Buffer.from(`${PROGRAM_STARTS_LINE}\n`, "utf8");

/** Where the text a tail reads starts in an output file: after the run script's line when `head`
 * (the file's first `MARKER_SEARCH_BYTES`, or all of it) holds it, and never more than
 * `TAIL_READ_BYTES` from the end of a file `size` bytes long. */
export function outputStart(head: Buffer, size: number): { started: boolean; start: number } {
  const marker = head.indexOf(MARKER);
  const after = marker === -1 ? 0 : marker + MARKER.length;
  return { started: marker !== -1, start: Math.max(after, size - TAIL_READ_BYTES) };
}

/** A run's output file, or nothing when it cannot be read. */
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

/** How a run's output ends: the tail the window shows, the run script's PATH refusal with the
 * PATH it read, or `env` saying it started nothing, with its code and reason. */
type OutputEnd =
  | { kind: "tail"; tail: string | null }
  | { kind: "unsafePath"; path: string | null }
  | { kind: "envStartedNothing"; code: EnvExit; reason: string };

/** `env`'s codes when it starts nothing (`EnvExit`). */
const ENV_NOT_FOUND = 127;
const ENV_CANNOT_START = 126;

/** `env`'s reason for starting nothing, when the last line of `stderr` is exactly
 * `env: <program>: <reason>`, `program` being the word the run handed `env`; else null. Read whole,
 * so a long `program` is compared in full (see the header). The reason is someone's text on the
 * reader's screen, so it is scrubbed (`withoutUnshowable`) and capped. */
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

/** The PATH the run script printed after `UNSAFE_PATH_LINE`, from stderr that holds no program
 * output, or null when it is not there. */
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

/** `program` is the run's first argument, the word `env` was handed. */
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

/** The entries of a PATH that Review will not run under (`UnsafePathEntry`), as it spells them:
 * not a full path, or, given the worktree, the worktree or a folder under it, compared as text
 * exactly as the run script compares them. */
export function unsafePathEntries(path: string, worktree: string | null): UnsafePathEntry[] {
  return path.split(":").flatMap((entry): UnsafePathEntry[] => {
    if (!entry.startsWith("/")) {
      return [{ entry, why: "notFull" }];
    }
    const inside = worktree !== null && (entry === worktree || entry.startsWith(`${worktree}/`));
    return inside ? [{ entry, why: "inWorktree" }] : [];
  });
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

/** Whether `directory` is exactly `levels` levels inside `root`, both resolved. */
function isLevelsInside(root: string, directory: string, levels: number): boolean {
  return isInside(root, directory) && relative(root, directory).split(sep).length === levels;
}

/** A target's directory under `root`, and how many levels below it that is. */
function targetLocation(root: string, target: CommandTarget): { path: string; levels: number } {
  switch (target.kind) {
    case "pullRequest":
      return { path: worktreeLocation(root, target.pullRequest), levels: 2 };
    case "branch":
      return { path: branchLocation(root, target.repo, target.branch), levels: 3 };
  }
}

/** Makes the run's directory and writes its prompt; see the header for the rules. Throws when any
 * of it cannot be done. */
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

/** A branch's working tree as the run may start in it: a directory, not a link. */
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

/** The history file main last wrote for the target (`pr:history`, `local:prepare`), or "" when
 * there is none to hand over. */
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

/** The two values that say what the run is for. A branch has no address: `{pr}` is empty. */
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

/** The thirteen values: one literal, so the compiler holds every name. */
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
    REVIEWER_FOCUS: values.focus,
  };
}

/** The most of the check's output kept: the longest PATH a run can hand `env`, with 64 KiB of room
 * for a startup file's chatter before it. macOS's `ARG_MAX`, 1 MiB, bounds a program's arguments
 * and environment together, and the run's PATH is in `env`'s environment, so a longer one fails
 * every run with `E2BIG` whatever the check says. The cap was 64 KiB, and a PATH of a thousand
 * folders (the fifth verifier's) passed it, so Settings said the shell didn't answer in time when it
 * had answered at once. What a startup file writes before the PATH beyond the 64 KiB is still read
 * as no answer: that is the reader's own file talking (the same limit as the run's
 * `MARKER_SEARCH_BYTES`). */
const ARG_MAX = 1024 * 1024;
const CHECK_OUTPUT_MAX = ARG_MAX + 64 * 1024;

/** What the check script printed (`shell.ts`): its PATH, and what the shell itself would run for
 * the name in a terminal. */
type CheckOutput = { path: string; shellMeaning: ShellMeaning | null };

/** The check script's last three NULs and what lies between them, or null while they have not all
 * arrived. A startup file may print before them, never after: the script is the last thing the
 * shell runs. */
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

/** What `execve` would answer for a file that is there or not, as `stat` and `access` say. */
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

/** How much of a file is read for its `#!` line. */
const SHEBANG_READ = 512;

/** The interpreter a file's `#!` line names, or null when it names none: then `execve` answers
 * `ENOEXEC` and `execvp` runs the file with `/bin/sh`, which starts it. Two shapes of the reader's
 * own script are read otherwise than the kernel reads them, and left so: a relative interpreter
 * (`#!relsh`), which this reads from main's folder and the kernel from the worktree, and a `#!`
 * line longer than `SHEBANG_READ` with no line break in it. */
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

/** What `execve` would answer for `candidate` (`program-lookup.ts` has the rule): its own file,
 * then the interpreter its `#!` names, which the kernel starts in its place. A missing interpreter
 * is `ENOENT` and one that cannot be run `EACCES` (measured with `env`, `evidence/fix-verify4`). */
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

/** The check's answer from the shell's output: a PATH Review will not run under, else the file
 * `env` would start for `expanded` on that PATH, with what the shell itself makes of a bare name. */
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
  const latest = new Map<string, Watched>();
  /** Targets whose run is being prepared: reserved before the first await, so two presses cannot
   * both find the slot free. */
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
      watch(watched, exit, files, worktree, argv[0]);
    }
    latest.set(commandTargetKey(target), watched);
    deps.changed();
    return { ok: true, run: watched.run };
  };

  /** `program` is the word as sentences name it; `expanded` is `programOf`'s, the run's first
   * argument, which the check looks at as it is. */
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
      const answer = (check: CommandCheck | Promise<CommandCheck>): void => {
        if (!answered) {
          answered = true;
          clearTimeout(timer);
          resolve(check);
        }
      };
      // Answered once the exit is known and the script's text is out: a daemon a startup file
      // started may hold stdout open long after the shell is done, so waiting for the pipe to close
      // would turn a found program into no answer.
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
