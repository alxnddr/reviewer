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
  const name = shellPath.slice(shellPath.lastIndexOf("/") + 1);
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

export type ProgramPart = Exclude<CommandPart, { kind: "value" }>;

export type CommandLine = { program: readonly ProgramPart[]; arguments: readonly CommandWord[] };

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

const NAME_START = /^[A-Za-z_]$/u;
const NAME_CHARACTER = /^[A-Za-z0-9_]$/u;
const BLANKS: ReadonlySet<string> = new Set([" ", "\t"]);
const LINE_BREAK = /[\n\r]/u;
// oxlint-disable-next-line no-control-regex -- finding control characters is the point
const CONTROL = /^[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]$/u;
const OPERATOR_CHARACTERS: ReadonlySet<string> = new Set(["&", "|", ";", "<", ">"]);

const UNQUOTED_SPECIALS: ReadonlyMap<string, SpecialConstruct> = new Map([
  ["(", "subshell"],
  [")", "subshell"],
  ["`", "substitution"],
  ["\\", "backslash"],
  ["*", "glob"],
  ["?", "glob"],
  ["[", "glob"],
  ["]", "glob"],
  ["^", "glob"],
  ["#", "comment"],
  ["!", "history"],
]);

const DOUBLE_QUOTED_SPECIALS: ReadonlyMap<string, SpecialConstruct> = new Map([
  ["`", "substitution"],
  ["\\", "backslash"],
  ["!", "history"],
]);

function bracedNameAt(text: string, at: number): { name: string; end: number } | null {
  if (text[at] !== "{" || !NAME_START.test(text[at + 1] ?? "")) {
    return null;
  }
  let end = at + 2;
  while (NAME_CHARACTER.test(text[end] ?? "")) {
    end += 1;
  }
  return text[end] === "}" ? { name: text.slice(at + 1, end), end: end + 1 } : null;
}

function valueNamed(name: string): CommandValueName | null {
  return COMMAND_VALUES.find((value) => value === name) ?? null;
}

function operatorConstruct(run: string): SpecialConstruct {
  if (run.includes("<") || run.includes(">")) {
    return "redirect";
  }
  if (run.startsWith("&&")) {
    return "and";
  }
  if (run.startsWith("||")) {
    return "or";
  }
  if (run.startsWith("|")) {
    return "pipe";
  }
  return run.startsWith("&") ? "background" : "sequence";
}

function dollarText(text: string, at: number): { construct: SpecialConstruct; text: string } {
  const next = text[at + 1] ?? "";
  if (next === "(") {
    return { construct: "substitution", text: "$(" };
  }
  if (next === "{") {
    const close = text.indexOf("}", at);
    return { construct: "variable", text: close === -1 ? "${" : text.slice(at, close + 1) };
  }
  if (!NAME_START.test(next)) {
    return { construct: "variable", text: text.slice(at, at + 2) };
  }
  let end = at + 2;
  while (NAME_CHARACTER.test(text[end] ?? "")) {
    end += 1;
  }
  return { construct: "variable", text: text.slice(at, end) };
}

type OpenWord = {
  start: number;
  parts: CommandPart[];
  quoted: boolean;
  unquotedSeen: boolean;
  equalsSeen: boolean;
  refusedEquals: EqualsPlace | null;
};

function freshWord(start: number): OpenWord {
  return {
    start,
    parts: [],
    quoted: false,
    unquotedSeen: false,
    equalsSeen: false,
    refusedEquals: null,
  };
}

function pushText(word: OpenWord, piece: string): void {
  const last = word.parts.at(-1);
  if (last?.kind === "text") {
    word.parts[word.parts.length - 1] = { kind: "text", text: last.text + piece };
  } else {
    word.parts.push({ kind: "text", text: piece });
  }
}

function programText(word: CommandWord): string {
  return word
    .map((part) => (part.kind === "text" ? part.text : part.kind === "home" ? "~" : ""))
    .join("");
}

function programRefusals(word: CommandWord, typed: string): CommandRefusal[] {
  const refusals: CommandRefusal[] = [];
  for (const part of word) {
    if (part.kind === "value") {
      refusals.push({ kind: "valueInProgram", name: part.name });
    }
  }
  const text = programText(word);
  if (text === "") {
    return [...refusals, { kind: "emptyProgram" }];
  }
  if (text.includes("=")) {
    refusals.push({ kind: "assignment", text: typed });
  }
  if (text.startsWith("-")) {
    refusals.push({ kind: "programDash", word: text });
  }
  if (word[0]?.kind !== "home" && text.includes("/") && !text.startsWith("/")) {
    refusals.push({ kind: "relativeProgram", word: text });
  }
  return refusals;
}

type PlacedReading = { reading: CommandReading; places: ReadonlyMap<string, number> };

function placeKey(construct: SpecialConstruct, text: string): string {
  return JSON.stringify([construct, text]);
}

export function readCommand(text: string): CommandReading {
  return readPlaced(text).reading;
}

export function refusedAt(text: string, construct: SpecialConstruct, piece: string): number | null {
  return readPlaced(text).places.get(placeKey(construct, piece)) ?? null;
}

function readPlaced(text: string): PlacedReading {
  const refusals = new Map<string, CommandRefusal>();
  const places = new Map<string, number>();
  const notes = new Map<string, CommandNote>();
  const words: CommandWord[] = [];
  let firstTyped = "";
  const uses = new Set<CommandValueName>();
  let word: OpenWord | null = null;
  let quote: "'" | '"' | null = null;
  let at = 0;
  let singleClosedAt = -1;

  const refuse = (refusal: CommandRefusal): void => {
    refusals.set(JSON.stringify(refusal), refusal);
  };
  const special = (construct: SpecialConstruct, piece: string, place = at): void => {
    const key = placeKey(construct, piece);
    if (!places.has(key)) {
      places.set(key, place);
    }
    refuse({ kind: "special", construct, text: piece });
  };
  const open = (): OpenWord => {
    word ??= freshWord(at);
    return word;
  };
  const endWord = (): void => {
    if (word !== null && word.refusedEquals !== null) {
      refuse({ kind: "equals", word: text.slice(word.start, at), at: word.refusedEquals });
    }
    if (word !== null && (word.parts.length > 0 || word.quoted)) {
      if (words.length === 0) {
        firstTyped = text.slice(word.start, at);
      }
      words.push(word.parts);
    }
    word = null;
  };

  const placeholder = (current: OpenWord): boolean => {
    const braced = bracedNameAt(text, at);
    if (braced === null) {
      return false;
    }
    const name = valueNamed(braced.name);
    if (name !== null) {
      current.parts.push({ kind: "value", name });
      uses.add(name);
    } else if (quote === null) {
      refuse({ kind: "unknownPlaceholder", name: braced.name });
    } else {
      notes.set(braced.name, { kind: "literalBraces", name: braced.name });
      pushText(current, text.slice(at, braced.end));
    }
    at = braced.end;
    return true;
  };

  const unquotedStep = (): void => {
    const character = text[at] ?? "";
    if (BLANKS.has(character)) {
      endWord();
      at += 1;
      return;
    }
    const current = open();
    const atStart = current.parts.length === 0 && !current.quoted;
    if (character === "'" || character === '"') {
      if (character === "'" && at === singleClosedAt) {
        special("doubledQuote", "''", at - 1);
      }
      current.quoted = true;
      quote = character;
      at += 1;
      return;
    }
    if (placeholder(current)) {
      current.unquotedSeen = true;
      return;
    }
    if (OPERATOR_CHARACTERS.has(character)) {
      let end = at;
      while (OPERATOR_CHARACTERS.has(text[end] ?? "")) {
        end += 1;
      }
      const run = text.slice(at, end);
      special(operatorConstruct(run), run);
      at = end;
      return;
    }
    if (character === "$") {
      const found = dollarText(text, at);
      special(found.construct, found.text);
      at += found.text.length;
      return;
    }
    if (character === "~") {
      const next = text[at + 1];
      if (atStart && (next === undefined || next === "/" || BLANKS.has(next))) {
        current.parts.push({ kind: "home" });
      } else {
        special("tilde", "~");
      }
    } else if (character === "=" && (!current.unquotedSeen || current.equalsSeen)) {
      current.refusedEquals ??= current.unquotedSeen ? "again" : "start";
    } else if (character === "{" || character === "}") {
      special("braces", character);
    } else if (CONTROL.test(character)) {
      special("control", character);
    } else {
      const construct = UNQUOTED_SPECIALS.get(character);
      if (construct === undefined) {
        pushText(current, character);
      } else {
        special(construct, character);
      }
    }
    current.unquotedSeen = true;
    if (character === "=") {
      current.equalsSeen = true;
    }
    at += 1;
  };

  const quotedStep = (current: OpenWord, inside: "'" | '"'): void => {
    const character = text[at] ?? "";
    if (character === inside) {
      quote = null;
      at += 1;
      if (inside === "'") {
        singleClosedAt = at;
      }
      return;
    }
    if (placeholder(current)) {
      return;
    }
    if (inside === '"' && character === "$") {
      const found = dollarText(text, at);
      special(found.construct, found.text);
      at += found.text.length;
      return;
    }
    const construct =
      inside === '"'
        ? DOUBLE_QUOTED_SPECIALS.get(character)
        : character === "\\"
          ? "backslash"
          : undefined;
    if (construct !== undefined) {
      special(construct, character);
    } else if (CONTROL.test(character)) {
      special("control", character);
    } else {
      pushText(current, character);
    }
    at += 1;
  };

  while (at < text.length) {
    if (quote === null) {
      unquotedStep();
    } else {
      quotedStep(open(), quote);
    }
  }
  if (quote !== null) {
    refuse({ kind: "unclosed", quote });
  }
  endWord();

  const first = words[0];
  if (first !== undefined) {
    for (const refusal of programRefusals(first, firstTyped)) {
      refuse(refusal);
    }
  }
  const lengthRefusals: CommandRefusal[] = [
    ...(LINE_BREAK.test(text) ? [{ kind: "multiline" } as const] : []),
    ...(text.length > AGENT_COMMAND_MAX ? [{ kind: "tooLong" } as const] : []),
  ];
  const all = [...lengthRefusals, ...refusals.values()];
  if (all.length > 0) {
    return { reading: { kind: "refused", refusals: all }, places };
  }
  if (first === undefined) {
    return { reading: { kind: "empty" }, places };
  }
  const handsOverPrompt = uses.has("prompt") || uses.has("prompt_file");
  const reading: CommandReading = {
    kind: "accepted",
    line: {
      program: first.filter((part): part is ProgramPart => part.kind !== "value"),
      arguments: words.slice(1),
    },
    program: programText(first),
    uses,
    notes: [...notes.values(), ...(handsOverPrompt ? [] : [{ kind: "noPrompt" } as const])],
  };
  return { reading, places };
}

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
