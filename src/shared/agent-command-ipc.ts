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

const SHELL_FAMILIES = {
  zsh: "zsh",
  bash: "bash",
  fish: "fish",
  posix: "posix",
  unsupported: "unsupported",
} as const satisfies { [Family in ShellFamily]: Family };

export const ShellFamilySchema = z.enum(SHELL_FAMILIES);

export const UnsafePathEntry = z.object({
  entry: z.string(),
  why: z.enum(["notFull", "inWorktree"]),
});
export type UnsafePathEntry = z.infer<typeof UnsafePathEntry>;

export const ShellMeaning = z.enum(["alias", "shell"]);
export type ShellMeaning = z.infer<typeof ShellMeaning>;

export const PassedOver = z.object({
  path: z.string(),
  why: z.enum(["folder", "notExecutable", "interpreterMissing", "interpreterUnusable"]),
});
export type PassedOver = z.infer<typeof PassedOver>;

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

export const CommandOff = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("exposed") }),
  z.object({ kind: z.literal("shellUnsupported") }),
]);
export type CommandOff = z.infer<typeof CommandOff>;

export const LoginShell = z.object({ name: z.string(), family: ShellFamilySchema });
export type LoginShell = z.infer<typeof LoginShell>;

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

const LineRefusal = z.discriminatedUnion("code", [
  z.object({ code: z.literal("invalid"), refusals: z.array(CommandRefusalSchema).min(1) }),
  z.object({ code: z.literal("unshowable") }),
]);
export type LineRefusal = z.infer<typeof LineRefusal>;

const StatusBase = z.object({ check: CommandCheck, shell: LoginShell, off: CommandOff.nullable() });

export const AgentCommandStatus = z.union([
  StatusBase.extend({ command: z.string().max(AGENT_COMMAND_MAX).nullable(), refused: z.null() }),
  StatusBase.extend({
    command: z.null(),
    refused: z.object({ text: z.string().max(AGENT_COMMAND_MAX), why: LineRefusal }),
  }),
]);
export type AgentCommandStatus = z.infer<typeof AgentCommandStatus>;

export const CommandProposeRequest = z.object({ text: z.string().max(AGENT_COMMAND_MAX) });
export type CommandProposeRequest = z.infer<typeof CommandProposeRequest>;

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

export const COMMAND_PROMPT_MAX = 64 * 1024;

const NO_NUL = (text: string): boolean => !text.includes("\0");

export const FOCUS_MAX = 2000;

export const CommandTarget = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("pullRequest"), pullRequest: PullRequest }),
  z.object({ kind: z.literal("branch"), repo: RepoPath, branch: BranchName }),
]);
export type CommandTarget = z.infer<typeof CommandTarget>;

export function pullRequestTarget(pullRequest: PullRequest): CommandTarget {
  return { kind: "pullRequest", pullRequest };
}

export function commandTargetKey(target: CommandTarget): string {
  switch (target.kind) {
    case "pullRequest":
      return pullRequestKey(target.pullRequest);
    case "branch":
      return localBranchKey(target.repo, target.branch);
  }
}

const RunBase = z.object({
  target: CommandTarget,
  base: BranchName,
  head: CommitSha,
  title: z.string().max(TITLE_MAX),
  author: z.string().min(1).max(DISPLAY_NAME_MAX).nullable(),
  prompt: z.string().min(1).max(COMMAND_PROMPT_MAX).refine(NO_NUL, { error: "Prompt holds NUL" }),
  focus: z.string().max(FOCUS_MAX).refine(NO_NUL, { error: "Focus holds NUL" }),
});

export const CommandRunRequest = z.discriminatedUnion("kind", [
  RunBase.extend({ kind: z.literal("review") }),
  RunBase.extend({ kind: z.literal("reReview"), since: CommitSha }),
]);
export type CommandRunRequest = z.infer<typeof CommandRunRequest>;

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

export const ENV_REASON_MAX = 200;

// env exits 127 for no such file, 126 for any other failure to start.
export const EnvExit = z.union([z.literal(126), z.literal(127)]);
export type EnvExit = z.infer<typeof EnvExit>;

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
