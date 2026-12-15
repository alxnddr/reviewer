import {
  AGENT_COMMAND_MAX,
  COMMAND_VALUES,
  type CommandNote,
  type CommandPart,
  type CommandReading,
  type CommandRefusal,
  type CommandValueName,
  type CommandWord,
  type EqualsPlace,
  type SpecialConstruct,
} from "./agent-command";

// A program and its arguments, never a shell line: anything a shell would read specially is refused.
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
  ["{", "braces"],
  ["}", "braces"],
]);

const DOUBLE_QUOTED_SPECIALS: ReadonlyMap<string, SpecialConstruct> = new Map([
  ["`", "substitution"],
  ["\\", "backslash"],
  ["!", "history"],
]);

type Quote = "'" | '"';

type BracedName = { name: string; end: number };

type DollarText = { construct: SpecialConstruct; text: string };

type OpenWord = {
  start: number;
  parts: CommandPart[];
  quoted: boolean;
  unquotedSeen: boolean;
  equalsSeen: boolean;
  refusedEquals: EqualsPlace | null;
};

type Scan = {
  readonly text: string;
  at: number;
  quote: Quote | null;
  word: OpenWord | null;
  singleClosedAt: number;
  firstTyped: string;
  readonly words: CommandWord[];
  readonly refusals: Map<string, CommandRefusal>;
  readonly places: Map<string, number>;
  readonly notes: Map<string, CommandNote>;
  readonly uses: Set<CommandValueName>;
};

type PlacedReading = { reading: CommandReading; places: ReadonlyMap<string, number> };

function bracedNameAt(text: string, at: number): BracedName | null {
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

function dollarText(text: string, at: number): DollarText {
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

function pushText(word: OpenWord, piece: string): void {
  const last = word.parts.at(-1);
  if (last?.kind === "text") {
    word.parts[word.parts.length - 1] = { kind: "text", text: last.text + piece };
  } else {
    word.parts.push({ kind: "text", text: piece });
  }
}

function programText(word: CommandWord): string {
  return word.map((part) => (part.kind === "value" ? "" : programPartText(part))).join("");
}

function programPartText(part: Exclude<CommandPart, { kind: "value" }>): string {
  return part.kind === "text" ? part.text : "~";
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

function placeKey(construct: SpecialConstruct, text: string): string {
  return JSON.stringify([construct, text]);
}

function refuse(scan: Scan, refusal: CommandRefusal): void {
  scan.refusals.set(JSON.stringify(refusal), refusal);
}

function special(scan: Scan, construct: SpecialConstruct, piece: string, place = scan.at): void {
  const key = placeKey(construct, piece);
  if (!scan.places.has(key)) {
    scan.places.set(key, place);
  }
  refuse(scan, { kind: "special", construct, text: piece });
}

function openWord(scan: Scan): OpenWord {
  scan.word ??= {
    start: scan.at,
    parts: [],
    quoted: false,
    unquotedSeen: false,
    equalsSeen: false,
    refusedEquals: null,
  };
  return scan.word;
}

function endWord(scan: Scan): void {
  const word = scan.word;
  scan.word = null;
  if (word === null) {
    return;
  }
  const typed = scan.text.slice(word.start, scan.at);
  if (word.refusedEquals !== null) {
    refuse(scan, { kind: "equals", word: typed, at: word.refusedEquals });
  }
  if (word.parts.length > 0 || word.quoted) {
    if (scan.words.length === 0) {
      scan.firstTyped = typed;
    }
    scan.words.push(word.parts);
  }
}

function placeholder(scan: Scan, current: OpenWord): boolean {
  const braced = bracedNameAt(scan.text, scan.at);
  if (braced === null) {
    return false;
  }
  const name = valueNamed(braced.name);
  if (name !== null) {
    current.parts.push({ kind: "value", name });
    scan.uses.add(name);
  } else if (scan.quote === null) {
    refuse(scan, { kind: "unknownPlaceholder", name: braced.name });
  } else {
    scan.notes.set(braced.name, { kind: "literalBraces", name: braced.name });
    pushText(current, scan.text.slice(scan.at, braced.end));
  }
  scan.at = braced.end;
  return true;
}

function skipDollar(scan: Scan): void {
  const found = dollarText(scan.text, scan.at);
  special(scan, found.construct, found.text);
  scan.at += found.text.length;
}

function skipOperators(scan: Scan): void {
  let end = scan.at;
  while (OPERATOR_CHARACTERS.has(scan.text[end] ?? "")) {
    end += 1;
  }
  const run = scan.text.slice(scan.at, end);
  special(scan, operatorConstruct(run), run);
  scan.at = end;
}

function openQuote(scan: Scan, current: OpenWord, quote: Quote): void {
  // For zsh's rc_quotes, where '' inside single quotes is a literal quote.
  if (quote === "'" && scan.at === scan.singleClosedAt) {
    special(scan, "doubledQuote", "''", scan.at - 1);
  }
  current.quoted = true;
  scan.quote = quote;
  scan.at += 1;
}

function tilde(scan: Scan, current: OpenWord): void {
  const atStart = current.parts.length === 0 && !current.quoted;
  const next = scan.text[scan.at + 1];
  if (atStart && (next === undefined || next === "/" || BLANKS.has(next))) {
    current.parts.push({ kind: "home" });
  } else {
    special(scan, "tilde", "~");
  }
}

function unquotedCharacter(scan: Scan, current: OpenWord, character: string): void {
  if (character === "~") {
    tilde(scan, current);
  } else if (character === "=" && (!current.unquotedSeen || current.equalsSeen)) {
    current.refusedEquals ??= current.unquotedSeen ? "again" : "start";
  } else if (CONTROL.test(character)) {
    special(scan, "control", character);
  } else {
    const construct = UNQUOTED_SPECIALS.get(character);
    if (construct === undefined) {
      pushText(current, character);
    } else {
      special(scan, construct, character);
    }
  }
  current.unquotedSeen = true;
  if (character === "=") {
    current.equalsSeen = true;
  }
  scan.at += 1;
}

function unquotedStep(scan: Scan): void {
  const character = scan.text[scan.at] ?? "";
  if (BLANKS.has(character)) {
    endWord(scan);
    scan.at += 1;
    return;
  }
  const current = openWord(scan);
  if (character === "'" || character === '"') {
    openQuote(scan, current, character);
  } else if (placeholder(scan, current)) {
    current.unquotedSeen = true;
  } else if (OPERATOR_CHARACTERS.has(character)) {
    skipOperators(scan);
  } else if (character === "$") {
    skipDollar(scan);
  } else {
    unquotedCharacter(scan, current, character);
  }
}

function quotedConstruct(inside: Quote, character: string): SpecialConstruct | undefined {
  if (inside === '"') {
    return DOUBLE_QUOTED_SPECIALS.get(character);
  }
  return character === "\\" ? "backslash" : undefined;
}

function quotedStep(scan: Scan, current: OpenWord, inside: Quote): void {
  const character = scan.text[scan.at] ?? "";
  if (character === inside) {
    scan.quote = null;
    scan.at += 1;
    if (inside === "'") {
      scan.singleClosedAt = scan.at;
    }
    return;
  }
  if (placeholder(scan, current)) {
    return;
  }
  if (inside === '"' && character === "$") {
    skipDollar(scan);
    return;
  }
  const construct = quotedConstruct(inside, character);
  if (construct !== undefined) {
    special(scan, construct, character);
  } else if (CONTROL.test(character)) {
    special(scan, "control", character);
  } else {
    pushText(current, character);
  }
  scan.at += 1;
}

function scanned(text: string): Scan {
  const scan: Scan = {
    text,
    at: 0,
    quote: null,
    word: null,
    singleClosedAt: -1,
    firstTyped: "",
    words: [],
    refusals: new Map(),
    places: new Map(),
    notes: new Map(),
    uses: new Set(),
  };
  while (scan.at < text.length) {
    if (scan.quote === null) {
      unquotedStep(scan);
    } else {
      quotedStep(scan, openWord(scan), scan.quote);
    }
  }
  if (scan.quote !== null) {
    refuse(scan, { kind: "unclosed", quote: scan.quote });
  }
  endWord(scan);
  return scan;
}

function readingOf(scan: Scan): CommandReading {
  const first = scan.words[0];
  if (first !== undefined) {
    for (const refusal of programRefusals(first, scan.firstTyped)) {
      refuse(scan, refusal);
    }
  }
  const lengthRefusals: CommandRefusal[] = [
    ...(LINE_BREAK.test(scan.text) ? [{ kind: "multiline" } as const] : []),
    ...(scan.text.length > AGENT_COMMAND_MAX ? [{ kind: "tooLong" } as const] : []),
  ];
  const all = [...lengthRefusals, ...scan.refusals.values()];
  if (all.length > 0) {
    return { kind: "refused", refusals: all };
  }
  if (first === undefined) {
    return { kind: "empty" };
  }
  const handsOverPrompt = scan.uses.has("prompt") || scan.uses.has("prompt_file");
  return {
    kind: "accepted",
    line: {
      program: first.filter((part) => part.kind !== "value"),
      arguments: scan.words.slice(1),
    },
    program: programText(first),
    uses: scan.uses,
    notes: [...scan.notes.values(), ...(handsOverPrompt ? [] : [{ kind: "noPrompt" } as const])],
  };
}

function readPlaced(text: string): PlacedReading {
  const scan = scanned(text);
  return { reading: readingOf(scan), places: scan.places };
}

export function readCommand(text: string): CommandReading {
  return readPlaced(text).reading;
}

export function refusedAt(text: string, construct: SpecialConstruct, piece: string): number | null {
  return readPlaced(text).places.get(placeKey(construct, piece)) ?? null;
}
