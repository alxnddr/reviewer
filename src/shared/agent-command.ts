import { baseName } from "./path-name";
import type { PullRequest } from "./pull-request";

export const COMMAND_VALUES = [
  "worktree",
  "prompt_file",
  "prompt",
  "title",
  "label",
  "pr",
  "base",
  "head",
  "since",
  "history",
  "author",
  "kind",
  "focus",
] as const;
export type CommandValueName = (typeof COMMAND_VALUES)[number];

const VARIABLES = {
  worktree: "REVIEWER_WORKTREE",
  prompt_file: "REVIEWER_PROMPT_FILE",
  prompt: "REVIEWER_PROMPT",
  title: "REVIEWER_TITLE",
  label: "REVIEWER_LABEL",
  pr: "REVIEWER_PR",
  base: "REVIEWER_BASE",
  head: "REVIEWER_HEAD",
  since: "REVIEWER_SINCE",
  history: "REVIEWER_HISTORY",
  author: "REVIEWER_AUTHOR",
  kind: "REVIEWER_KIND",
  focus: "REVIEWER_FOCUS",
} as const satisfies { [Name in CommandValueName]: `REVIEWER_${Uppercase<Name>}` };

export type CommandVariable = (typeof VARIABLES)[CommandValueName];

export function variableOf(name: CommandValueName): CommandVariable {
  return VARIABLES[name];
}

export type ShellFamily = "zsh" | "bash" | "fish" | "posix" | "unsupported";

const POSIX_SHELLS: ReadonlySet<string> = new Set(["sh", "dash", "ksh", "mksh"]);

export function shellFamily(shellPath: string): ShellFamily {
  const name = baseName(shellPath);
  if (name === "zsh" || name === "bash" || name === "fish") {
    return name;
  }
  return POSIX_SHELLS.has(name) ? "posix" : "unsupported";
}

export const AGENT_COMMAND_MAX = 2000;

export type CommandPart =
  | { kind: "text"; text: string }
  | { kind: "value"; name: CommandValueName }
  | { kind: "home" };

export type CommandWord = readonly CommandPart[];

type ProgramPart = Exclude<CommandPart, { kind: "value" }>;

type CommandLine = { program: readonly ProgramPart[]; arguments: readonly CommandWord[] };

export const SPECIAL_CONSTRUCTS = [
  "and",
  "or",
  "pipe",
  "background",
  "sequence",
  "redirect",
  "subshell",
  "variable",
  "substitution",
  "backslash",
  "glob",
  "comment",
  "history",
  "tilde",
  "braces",
  "doubledQuote",
  "control",
] as const;
export type SpecialConstruct = (typeof SPECIAL_CONSTRUCTS)[number];

export type CommandRefusal =
  | { kind: "multiline" }
  | { kind: "tooLong" }
  | { kind: "unclosed"; quote: "'" | '"' }
  | { kind: "special"; construct: SpecialConstruct; text: string }
  | { kind: "unknownPlaceholder"; name: string }
  | { kind: "equals"; word: string; at: EqualsPlace }
  | { kind: "assignment"; text: string }
  | { kind: "relativeProgram"; word: string }
  | { kind: "programDash"; word: string }
  | { kind: "valueInProgram"; name: CommandValueName }
  | { kind: "emptyProgram" };

export type EqualsPlace = "start" | "again";

export type CommandNote = { kind: "literalBraces"; name: string } | { kind: "noPrompt" };

export type CommandReading =
  | { kind: "empty" }
  | {
      kind: "accepted";
      line: CommandLine;
      program: string;
      uses: ReadonlySet<CommandValueName>;
      notes: readonly CommandNote[];
    }
  | { kind: "refused"; refusals: readonly CommandRefusal[] };

function partText(
  part: CommandPart,
  values: Readonly<Record<CommandValueName, string>>,
  home: string,
): string {
  switch (part.kind) {
    case "text":
      return part.text;
    case "value":
      return values[part.name];
    case "home":
      return home;
  }
}

export function programOf(line: CommandLine, home: string): string {
  return line.program.map((part) => (part.kind === "text" ? part.text : home)).join("");
}

export function argvOf(
  line: CommandLine,
  values: Readonly<Record<CommandValueName, string>>,
  home: string,
): [string, ...string[]] {
  const join = (word: CommandWord): string =>
    word.map((part) => partText(part, values, home)).join("");
  return [programOf(line, home), ...line.arguments.map(join)];
}

// herdr's agent-name rule: [a-z][a-z0-9_-]{0,31}.
const LABEL_MAX = 32;
const NOT_LABEL = /[^a-z0-9]+/gu;

function labelWithin(prefix: string, slug: string, number: number): string {
  const tail = `-${number}`;
  const repository = slug.slice(0, LABEL_MAX - prefix.length - tail.length).replace(/-+$/u, "");
  return repository === "" ? `${prefix}${number}` : `${prefix}${repository}${tail}`;
}

export function commandLabel(pr: PullRequest): string {
  const slug = pr.repo
    .toLowerCase()
    .replaceAll(NOT_LABEL, "-")
    .replaceAll(/^-+|-+$/gu, "");
  const label = labelWithin("", slug, pr.number);
  return /^[a-z]/u.test(label) ? label : labelWithin("pr-", slug, pr.number);
}

export function branchCommandLabel(repoName: string, branch: string): string {
  const slug = (text: string): string =>
    text
      .toLowerCase()
      .replaceAll(NOT_LABEL, "-")
      .replaceAll(/^-+|-+$/gu, "");
  const joined = [slug(repoName), slug(branch)].filter((part) => part !== "").join("-");
  const label = /^[a-z]/u.test(joined) ? joined : `branch-${joined}`;
  return label.slice(0, LABEL_MAX).replace(/-+$/u, "");
}
