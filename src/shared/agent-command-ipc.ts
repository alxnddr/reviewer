import * as z from "zod";
import {
  AGENT_COMMAND_MAX,
  COMMAND_VALUES,
  SPECIAL_CONSTRUCTS,
  type CommandRefusal,
  type ShellFamily,
} from "./agent-command";
import { BranchName, CommitSha, RepoPath } from "./git";
import { DISPLAY_NAME_MAX, TITLE_MAX } from "./github-ipc";
import { localBranchKey } from "./local-branches-ipc";
import { PullRequest, pullRequestKey } from "./pull-request";

// The wire contract for the reader's command (`main/agent-command/`): the program and arguments
// Review runs through the reader's login shell, inside the pull request's worktree. Main keeps the
// line and runs it; the window edits a draft, proposes it, and draws what main reports.
//
// **The window sends values, never a path or a program.** A run names a pull request and what the
// prompt and the values hold (its title, its base, the commits). Main computes the worktree from
// the pull request (`worktreeLocation`, the folder the command starts in), and the history file's
// path the same way (`historyLocation`), so no path a window chose is ever a directory main runs
// in or a file it hands over. The program is the line main saved after the reader confirmed it in
// main's own dialog, so the window never names one either: `command:propose` carries a line, and
// main asks the reader before it keeps it.
//
// **`command:run` answers once the shell has started, not when it ends.** The reader's command
// may run for minutes (an agent starting) or return at once (a script that opens a terminal);
// nothing waits on it. Main answers with the run as it stands, `running` or `didNotStart`, and
// then sends the payload-free `command:runs-changed` on every change of state, after which the
// window asks `command:runs` again: the one answer about runs, so a run started from one surface
// shows on every other.
//
// **`{history}` is a path or empty, never a sentence.** In a prompt, a history file that could
// not be written becomes a phrase saying so (`shared/prompt-history.ts`), because a prompt is read by
// an agent. A command is read by a script, and a sentence where a script expects a path is a bug,
// so here it is the empty string, and main decides it by looking for the file, not by the window's
// word.

const SHELL_FAMILIES = {
  zsh: "zsh",
  bash: "bash",
  fish: "fish",
  posix: "posix",
  unsupported: "unsupported",
} as const satisfies { [Family in ShellFamily]: Family };

/** `ShellFamily`, every member and no other: the table above is checked against the type. */
export const ShellFamilySchema = z.enum(SHELL_FAMILIES);

/** A PATH folder Review will not run the command under, as the PATH spells it (`""` for an empty
 * entry): one that is not a full path, which in the pull request's worktree is a folder of the
 * pull request's, or one inside the worktree. */
export const UnsafePathEntry = z.object({
  entry: z.string(),
  why: z.enum(["notFull", "inWorktree"]),
});
export type UnsafePathEntry = z.infer<typeof UnsafePathEntry>;

/** What the login shell itself would run for a bare name, in a terminal, instead of a file: an
 * alias, or part of the shell (a function, a builtin or a reserved word). Review never runs either. */
export const ShellMeaning = z.enum(["alias", "shell"]);
export type ShellMeaning = z.infer<typeof ShellMeaning>;

/** A file of the program's name that `env` passes over, and why (`main/agent-command/program-lookup.ts`). */
export const PassedOver = z.object({
  path: z.string(),
  why: z.enum(["folder", "notExecutable", "interpreterMissing", "interpreterUnusable"]),
});
export type PassedOver = z.infer<typeof PassedOver>;

/** What the check found for the saved command's program, asked after each confirmed save and on
 * each `command:check`: the login shell's PATH, walked the way `env` walks it when Review runs the
 * line (`main/agent-command/program-lookup.ts`), so what this says is what the run does.
 * `notChecked` is "no command, or not asked yet this launch". `found` carries the file Review
 * starts, and `shellMeaning` when a terminal would run the shell's own of that name instead.
 * `notFound`: no file `env` would start, with whether `env` looked the program up along the PATH
 * (`searched`: false for a path, `~` alone among them, which is the home's path), the shell's own
 * meaning of the name when there is one (the commonest reason) and the first file of that name it
 * passed over (a folder, a file that is not executable). `unsafePath` is a PATH holding a folder that is not a full path, so Review runs
 * nothing while it does. `noAnswer` is a login shell that did not answer in five seconds. */
export const CommandCheck = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("notChecked") }),
  z.object({
    kind: z.literal("found"),
    program: z.string(),
    path: z.string(),
    shellMeaning: ShellMeaning.nullable(),
  }),
  z.object({
    kind: z.literal("notFound"),
    program: z.string(),
    searched: z.boolean(),
    shellMeaning: ShellMeaning.nullable(),
    passedOver: PassedOver.nullable(),
  }),
  z.object({
    kind: z.literal("unsafePath"),
    program: z.string(),
    entries: z.array(UnsafePathEntry).min(1),
  }),
  z.object({ kind: z.literal("noAnswer") }),
]);
export type CommandCheck = z.infer<typeof CommandCheck>;

/** Why this run of the app will not run the command: started with a switch that exposes it
 * (`main/github/exposure.ts`), or a login shell whose quoting the script is not written for. */
export const CommandOff = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("exposed") }),
  z.object({ kind: z.literal("shellUnsupported") }),
]);
export type CommandOff = z.infer<typeof CommandOff>;

/** The login shell, by its file name and family, for the preview's reading and the sentences. */
export const LoginShell = z.object({ name: z.string(), family: ShellFamilySchema });
export type LoginShell = z.infer<typeof LoginShell>;

/** `CommandRefusal` on the wire, so the window reads what main read with the reader's own type;
 * `satisfies` holds it to that type, and main handing it `readCommand`'s refusals holds the other
 * direction. */
const CommandRefusalSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("multiline") }),
  z.object({ kind: z.literal("tooLong") }),
  z.object({ kind: z.literal("unclosed"), quote: z.enum(["'", '"']) }),
  z.object({
    kind: z.literal("special"),
    construct: z.enum(SPECIAL_CONSTRUCTS),
    text: z.string(),
  }),
  z.object({ kind: z.literal("unknownPlaceholder"), name: z.string() }),
  z.object({ kind: z.literal("equals"), word: z.string(), at: z.enum(["start", "again"]) }),
  z.object({ kind: z.literal("assignment"), text: z.string() }),
  z.object({ kind: z.literal("relativeProgram"), word: z.string() }),
  z.object({ kind: z.literal("programDash"), word: z.string() }),
  z.object({ kind: z.literal("valueInProgram"), name: z.enum(COMMAND_VALUES) }),
  z.object({ kind: z.literal("emptyProgram") }),
]) satisfies z.ZodType<CommandRefusal>;

/** Why a line main keeps will not run: what `readCommand` refuses in it, or a character the
 * confirmation could not have shown as itself. Shared by a proposal main turns down and a stored
 * line this build will not run. */
const LineRefusal = z.discriminatedUnion("code", [
  z.object({ code: z.literal("invalid"), refusals: z.array(CommandRefusalSchema).min(1) }),
  z.object({ code: z.literal("unshowable") }),
]);
export type LineRefusal = z.infer<typeof LineRefusal>;

const StatusBase = z.object({ check: CommandCheck, shell: LoginShell, off: CommandOff.nullable() });

/** The command as the window learns it. `command` is the saved line verbatim, or null for none.
 * `refused` is a line main keeps but will not run, because this build refuses it (hand-edited, or
 * saved by a build that read lines as shell text): never run, never dropped without a word, so
 * Settings can show it with the reason and the reader can change it or remove it. At most one of
 * the two is set. */
export const AgentCommandStatus = z.union([
  StatusBase.extend({ command: z.string().max(AGENT_COMMAND_MAX).nullable(), refused: z.null() }),
  StatusBase.extend({
    command: z.null(),
    refused: z.object({ text: z.string().max(AGENT_COMMAND_MAX), why: LineRefusal }),
  }),
]);
export type AgentCommandStatus = z.infer<typeof AgentCommandStatus>;

/** A proposed line, as the window's field holds it. Capped like the field; what else it may not be
 * is main's to answer as a refusal, so the window can say why. */
export const CommandProposeRequest = z.object({ text: z.string().max(AGENT_COMMAND_MAX) });
export type CommandProposeRequest = z.infer<typeof CommandProposeRequest>;

/** Why main did not keep a proposed line. `cancelled`: the reader pressed Cancel in main's dialog.
 * `exposed`, `shellUnsupported`: as `CommandOff`, before any dialog. `invalid`: `readCommand`
 * refuses the line, the same reading the window draws. `empty`: nothing but blanks, which is no
 * command (Remove takes one away). `unshowable`: a character the dialog cannot show as itself (a
 * control or direction character, or one drawn as nothing or as a line break), so the text the
 * reader would confirm and the text that runs could differ; main checks these before the dialog. */
export const ProposeRefusal = z.union([
  z.discriminatedUnion("code", [
    z.object({ code: z.literal("cancelled") }),
    z.object({ code: z.literal("exposed") }),
    z.object({ code: z.literal("shellUnsupported") }),
    z.object({ code: z.literal("empty") }),
  ]),
  LineRefusal,
]);
export type ProposeRefusal = z.infer<typeof ProposeRefusal>;

export const CommandProposeResponse = z.union([
  z.object({ ok: z.literal(true), status: AgentCommandStatus }),
  ProposeRefusal.and(z.object({ ok: z.literal(false) })),
]);
export type CommandProposeResponse = z.infer<typeof CommandProposeResponse>;

/** The most of a prompt a run carries: the template's cap many times over, for the values it
 * fills in, and far under what an environment variable may hold. */
export const COMMAND_PROMPT_MAX = 64 * 1024;

const NO_NUL = (text: string): boolean => !text.includes("\0");

/** The most of a focus the reader may type for one press. */
export const FOCUS_MAX = 2000;

/** What a run is for: a pull request, whose worktree main computes, or one of the reader's own
 * branches, a repository the projects scan found and a branch of it, whose working tree main
 * finds (`main/local-branches/prepare.ts`). The repository is a name for main to look up, never a
 * folder main starts in on the window's word. */
export const CommandTarget = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("pullRequest"), pullRequest: PullRequest }),
  z.object({ kind: z.literal("branch"), repo: RepoPath, branch: BranchName }),
]);
export type CommandTarget = z.infer<typeof CommandTarget>;

/** The target of a pull request's runs. */
export function pullRequestTarget(pullRequest: PullRequest): CommandTarget {
  return { kind: "pullRequest", pullRequest };
}

/** The key runs are kept by: one run per pull request, one per branch. */
export function commandTargetKey(target: CommandTarget): string {
  switch (target.kind) {
    case "pullRequest":
      return pullRequestKey(target.pullRequest);
    case "branch":
      return localBranchKey(target.repo, target.branch);
  }
}

/** What every run carries: what it is for, the values the window knows, and the prompt it built
 * from the reader's template. No path, no program. The title and the author are someone else's
 * text and are scrubbed in main (`withoutUnshowable`) before they become values; a prompt holding
 * NUL cannot be an environment variable at all, and is refused here. */
const RunBase = z.object({
  target: CommandTarget,
  base: BranchName,
  head: CommitSha,
  title: z.string().max(TITLE_MAX),
  author: z.string().min(1).max(DISPLAY_NAME_MAX).nullable(),
  prompt: z.string().min(1).max(COMMAND_PROMPT_MAX).refine(NO_NUL, { error: "Prompt holds NUL" }),
  /** What the reader asked this press to look hardest at, or empty for nothing in particular. */
  focus: z.string().max(FOCUS_MAX).refine(NO_NUL, { error: "Focus holds NUL" }),
});

/** One press's request: a first review, or a re-review since the commit the last review read. */
export const CommandRunRequest = z.discriminatedUnion("kind", [
  RunBase.extend({ kind: z.literal("review") }),
  RunBase.extend({ kind: z.literal("reReview"), since: CommitSha }),
]);
export type CommandRunRequest = z.infer<typeof CommandRunRequest>;

/** Why a press ran nothing, each one the window falls back to copying the prompt on.
 * `noCommand`: none saved (or removed meanwhile). `exposed`, `shellUnsupported`: as `CommandOff`.
 * `unsafePath`: the login shell's last check found a PATH folder that is not a full path
 * (`CommandCheck`). `running`: this target's last run has not ended. `noWorktree`: the
 * worktree main computes for the pull request is not a directory, or the branch is not one of a
 * scanned repository's with a working tree to run in. `promptNotWritten`: the prompt
 * file could not be written, so the command was not started without it. */
export const CommandRunRefusal = z.enum([
  "noCommand",
  "exposed",
  "shellUnsupported",
  "unsafePath",
  "running",
  "noWorktree",
  "promptNotWritten",
]);
export type CommandRunRefusal = z.infer<typeof CommandRunRefusal>;

const Instant = z.iso.datetime({ offset: true });

/** The most of `env`'s reason a run carries: its error strings are a few words long. */
export const ENV_REASON_MAX = 200;

/** `env`'s exit when it starts nothing: 127 when there is no file of the name, 126 for any other
 * reason (macOS's `env` exits so on a failed `execvp`). */
export const EnvExit = z.union([z.literal(126), z.literal(127)]);
export type EnvExit = z.infer<typeof EnvExit>;

/** Where a run is. `exited` carries the program's exit code and, for a non-zero one, the last
 * lines the program wrote (`tail`, scrubbed and capped by main), or null when it wrote none.
 * `envStartedNothing`: the program never ran, because `env` could not start it, with `env`'s code
 * and its own reason (scrubbed and capped by main); main decides it from `env`'s whole last line,
 * never the window from the tail, which is cut to a length a long program path fills. `signalled`
 * says whether the signal was the reader's Stop. `didNotStart`: the login shell could not be
 * spawned at all. `unsafePath`: the login shell started and the run script started nothing,
 * because the PATH it had in the worktree held a folder that is not a full path or one inside the
 * worktree (`entries`, empty only when the script's PATH could not be read back). */
export const CommandRunState = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("running") }),
  z.object({ kind: z.literal("stopping") }),
  z.object({
    kind: z.literal("exited"),
    code: z.int(),
    at: Instant,
    tail: z.string().nullable(),
  }),
  z.object({
    kind: z.literal("envStartedNothing"),
    code: EnvExit,
    reason: z.string().min(1).max(ENV_REASON_MAX),
    at: Instant,
  }),
  z.object({
    kind: z.literal("signalled"),
    signal: z.string(),
    byReader: z.boolean(),
    at: Instant,
  }),
  z.object({ kind: z.literal("didNotStart") }),
  z.object({ kind: z.literal("unsafePath"), at: Instant, entries: z.array(UnsafePathEntry) }),
]);
export type CommandRunState = z.infer<typeof CommandRunState>;

/** One run: the latest for its target this launch. `program` is the line's program as
 * `readCommand` reads it, for the sentences; `shell` the login shell's path, for "couldn't
 * start". */
export const CommandRun = z.object({
  target: CommandTarget,
  program: z.string(),
  shell: z.string(),
  startedAt: Instant,
  state: CommandRunState,
});
export type CommandRun = z.infer<typeof CommandRun>;

export const CommandRunResponse = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), run: CommandRun }),
  z.object({ ok: z.literal(false), code: CommandRunRefusal }),
]);
export type CommandRunResponse = z.infer<typeof CommandRunResponse>;

export const CommandRunsResponse = z.array(CommandRun);
export type CommandRunsResponse = z.infer<typeof CommandRunsResponse>;

export const CommandStopRequest = z.object({ target: CommandTarget });
export type CommandStopRequest = z.infer<typeof CommandStopRequest>;

export const CommandStopResponse = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true) }),
  z.object({ ok: z.literal(false), code: z.literal("notRunning") }),
]);
export type CommandStopResponse = z.infer<typeof CommandStopResponse>;
