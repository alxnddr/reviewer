import * as z from "zod";
import {
  AGENT_COMMAND_MAX,
  COMMAND_VALUES,
  UNFOLLOWED_CONSTRUCTS,
  WORD_EXPANSIONS,
  type CommandProblem,
  type ShellFamily,
} from "./agent-command";
import { BranchName, CommitSha } from "./git";
import { DISPLAY_NAME_MAX, TITLE_MAX } from "./github-ipc";
import { PullRequest } from "./pull-request";

// The wire contract for the reader's command (`main/agent-command/`): the line Review runs in the
// reader's login shell, inside the pull request's worktree. Main keeps the line and runs it; the
// window edits a draft, proposes it, and draws what main reports.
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
// not be written becomes a phrase saying so (`lib/prompt-history.ts`), because a prompt is read by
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

/** What the login shell said about the saved command's program, asked after each confirmed save
 * and on each `command:check`. `notChecked` is "no command, or not asked yet this launch";
 * `noProgram` is a line whose start names no program (`readCommand`'s `program` is null), so there
 * is nothing to ask about; `noAnswer` is a login shell that did not answer in five seconds. */
export const CommandCheck = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("notChecked") }),
  z.object({ kind: z.literal("found"), program: z.string() }),
  z.object({ kind: z.literal("notFound"), program: z.string() }),
  z.object({ kind: z.literal("noProgram") }),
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

/** The command as the window learns it: the saved line verbatim, or null for none. */
export const AgentCommandStatus = z.object({
  command: z.string().max(AGENT_COMMAND_MAX).nullable(),
  check: CommandCheck,
  shell: LoginShell,
  off: CommandOff.nullable(),
});
export type AgentCommandStatus = z.infer<typeof AgentCommandStatus>;

/** `CommandProblem` on the wire. Only the refusal kinds ever cross (`invalid`), but the schema
 * takes every arm, so the window reads what main read with the reader's own type; `satisfies`
 * holds it to that type, and main handing it `readCommand`'s problems holds the other direction. */
const CommandProblemSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("multiline") }),
  z.object({ kind: z.literal("tooLong") }),
  z.object({ kind: z.literal("unclosed"), opener: z.enum(["'", '"', "`", "$("]) }),
  z.object({
    kind: z.literal("unfollowed"),
    construct: z.enum(UNFOLLOWED_CONSTRUCTS),
    name: z.enum(COMMAND_VALUES),
  }),
  z.object({
    kind: z.literal("sharesWord"),
    expansion: z.enum(WORD_EXPANSIONS),
    name: z.enum(COMMAND_VALUES),
  }),
  z.object({ kind: z.literal("unknownPlaceholder"), name: z.string() }),
  z.object({ kind: z.literal("shellVariable"), name: z.enum(COMMAND_VALUES) }),
  z.object({ kind: z.literal("noPrompt") }),
  z.object({ kind: z.literal("fishSingleQuoteBackslash") }),
]) satisfies z.ZodType<CommandProblem>;

/** A proposed line, as the window's field holds it. Capped like the field; what else it may not be
 * is main's to answer as a refusal, so the window can say why. */
export const CommandProposeRequest = z.object({ text: z.string().max(AGENT_COMMAND_MAX) });
export type CommandProposeRequest = z.infer<typeof CommandProposeRequest>;

/** Why main did not keep a proposed line. `cancelled`: the reader pressed Cancel in main's dialog.
 * `exposed`, `shellUnsupported`: as `CommandOff`, before any dialog. `invalid`: the line has a
 * problem that stops Save (`refusesSave`), the same reading the window draws. `empty`: nothing but
 * blanks, which is no command (Remove takes one away). `unshowable`: a character the dialog
 * cannot show as itself (a control character, NUL among them, or a direction override), so the
 * text the reader would confirm and the text that runs could differ; `readCommand` does not report
 * these, so main does, before the dialog. */
export const ProposeRefusal = z.discriminatedUnion("code", [
  z.object({ code: z.literal("cancelled") }),
  z.object({ code: z.literal("exposed") }),
  z.object({ code: z.literal("shellUnsupported") }),
  z.object({ code: z.literal("invalid"), problems: z.array(CommandProblemSchema) }),
  z.object({ code: z.literal("empty") }),
  z.object({ code: z.literal("unshowable") }),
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

/** What every run carries: the pull request, the values the window knows, and the prompt it
 * built from the reader's template. No path, no program. The title and the author are someone
 * else's text and are scrubbed in main (`withoutUnshowable`) before they become values; a prompt
 * holding NUL cannot be an environment variable at all, and is refused here. */
const RunBase = z.object({
  pullRequest: PullRequest,
  base: BranchName,
  head: CommitSha,
  title: z.string().max(TITLE_MAX),
  author: z.string().min(1).max(DISPLAY_NAME_MAX).nullable(),
  prompt: z.string().min(1).max(COMMAND_PROMPT_MAX).refine(NO_NUL, { error: "Prompt holds NUL" }),
});

/** One press's request: a first review, or a re-review since the commit the last review read. */
export const CommandRunRequest = z.discriminatedUnion("kind", [
  RunBase.extend({ kind: z.literal("review") }),
  RunBase.extend({ kind: z.literal("reReview"), since: CommitSha }),
]);
export type CommandRunRequest = z.infer<typeof CommandRunRequest>;

/** Why a press ran nothing, each one the window falls back to copying the prompt on.
 * `noCommand`: none saved (or removed meanwhile). `exposed`, `shellUnsupported`: as `CommandOff`.
 * `running`: this pull request's last run has not ended. `noWorktree`: the worktree main computes
 * for the pull request is not a directory. `promptNotWritten`: the prompt file could not be
 * written, so the command was not started without it. */
export const CommandRunRefusal = z.enum([
  "noCommand",
  "exposed",
  "shellUnsupported",
  "running",
  "noWorktree",
  "promptNotWritten",
]);
export type CommandRunRefusal = z.infer<typeof CommandRunRefusal>;

const Instant = z.iso.datetime({ offset: true });

/** Where a run is. `exited` carries the exit code and, for a non-zero one, the last lines the
 * program wrote (`tail`, scrubbed and capped by main), or null when it wrote none. `signalled`
 * says whether the signal was the reader's Stop. `didNotStart`: the login shell could not be
 * spawned at all. */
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
    kind: z.literal("signalled"),
    signal: z.string(),
    byReader: z.boolean(),
    at: Instant,
  }),
  z.object({ kind: z.literal("didNotStart") }),
]);
export type CommandRunState = z.infer<typeof CommandRunState>;

/** One run: the latest for its pull request this launch. `program` is the line's program as
 * `readCommand` reads it, for the sentences; `shell` the login shell's path, for "couldn't start". */
export const CommandRun = z.object({
  pullRequest: PullRequest,
  program: z.string().nullable(),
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

export const CommandStopRequest = z.object({ pullRequest: PullRequest });
export type CommandStopRequest = z.infer<typeof CommandStopRequest>;

export const CommandStopResponse = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true) }),
  z.object({ ok: z.literal(false), code: z.literal("notRunning") }),
]);
export type CommandStopResponse = z.infer<typeof CommandStopResponse>;
