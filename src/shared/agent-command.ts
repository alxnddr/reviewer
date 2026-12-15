import type { PullRequest } from "./pull-request";

// The command a reader writes once in Settings for Review to run, and the one reading of it: the
// preview and its problems in the window, what main saves, and the argument list main hands the
// login shell all come from `readCommand`, so what the reader is shown and what runs cannot
// differ. Pure and node-free, because the renderer reads it too.
//
// **A program and its arguments, not a shell line.** The app reads the line itself, by a grammar
// small enough to say in three sentences: blanks separate arguments; single or double quotes group
// text into one argument and are removed; a `{placeholder}` is replaced by its value, as text,
// inside the argument it sits in. A leading `~/` (or a lone `~`) is the reader's home, which main
// fills in. Nothing else is special, and **anything a shell would treat specially is refused**,
// never passed through and never interpreted: outside quotes `| & ; < > ( ) $ \` \\ * ? [ ] # ! ^`
// and `~` anywhere but the start, braces that are not a placeholder, `=` starting an argument (zsh
// looks such a word up as a program) or a second `=` in one argument, and `''` closing one single
// quote and opening the next (zsh's `rc_quotes`; `readCommand` says both); inside double quotes `$`,
// a backtick, a backslash and `!` (history expansion in a terminal's bash 3.2 and zsh, even as the
// last character: `"Don't panic!"` is "event not found" in both, measured); inside single quotes a
// backslash (fish's escape there). Each refusal is a kind `lib/agent-command-words.ts` turns into
// one sentence that names the thing and a way out that works, which is nearly always quotes or a
// script named here.
//
// **The program word** is what main hands `/usr/bin/env` (`main/agent-command/shell.ts`), so it is
// held to what `env` reads as a program and nothing else: no `=` (`env` takes a leading
// `NAME=value` as a variable to set, even after `--`; `env NAME=value program …` is the way to set
// one), no leading `-` (an option of `env`'s), and no value (a title could be either, or a path).
// A name with a `/` must be a full path, `/…` or `~/…`: a relative one would be looked up from the
// pull request's worktree, where the command starts, so the file it named would be the author's.
// Whether the name is a program file at all, rather than an alias, a function or a word of the
// shell's own, is not this reading's to know: the login shell answers it after Save
// (`CommandCheck`), and `env` runs only a file either way. A list of shell words refused here was tried and found
// incomplete (zsh's `typeset` and `export` among the missing), which is why there is none.
//
// **The invariant, held by a property test against the real shells**
// (`agent-command-shells.test.ts`): for every line `readCommand` accepts, zsh, bash, sh, dash and
// ksh, reading the same line as shell text with plain tokens in the placeholders' places, produce
// exactly the argument list `argvOf` computes. So a line Reviewer takes hands the program the same
// arguments a terminal would; a line that would not is refused with a sentence that says what to
// type.
//
// **Values never touch shell text.** Main runs the login shell on a constant script per family
// (`main/agent-command/shell.ts`: `/usr/bin/env -- "$@"`, or fish's `$argv`) and hands it
// `argvOf`'s list as its arguments, so no shell parses a word the reader or a pull request wrote,
// under any option the reader's startup files set: there is no spot on a line a value could land
// in wrongly. Splitting, globbing, tilde, brace, `=`, arithmetic and substitution cannot happen to
// a value. The one limit
// left is the reader's program: one that evaluates its arguments (`sh -c`, `eval`, `osascript -e`,
// a tmux command string) evaluates a value placed in them. The preview draws each argument as one
// box so a value sitting inside such a string can be seen.
//
// **Why not the shell line this replaced.** A scanner turned each placeholder into a quoted
// reference to a `REVIEWER_*` variable inside the reader's line, and the shell parsed the result.
// Two independent verifications found accepted lines where a value did not arrive as one argument
// as it was: a `case` arm inside a quoted `$( )`, `$$(` that the scanner read as a substitution,
// zsh's `=` lookup after empty quotes, ksh's `@( )` inside a brace word. Each fix was another
// entry in a list of constructs the scanner did not follow, and the premise under all of them, that
// a scanner here can know how five shells under the reader's options read every spot on a line, is
// what failed. Aliases, `&&`, pipes and shell variables went with it; a script named here has all
// of them, and the `REVIEWER_*` variables are still set for one.
//
// The words that explain each refusal live in the renderer (`lib/agent-command-words.ts`), not
// here: `never-submit.test.ts` reads every string literal under `src/shared/`, and help sentences
// have no business in that scan.

/** The values a command can name, as `{name}`. Each is also set, as `variableOf(name)`, for every
 * run; an absent one is the empty string, so a script under `set -u` never trips. */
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

/** One value's environment variable: `REVIEWER_` and the name upper-cased, one rule, held by the
 * compiler (each entry must equal its key's upper case), so the two spellings cannot drift. No
 * name ends in `PATH`, because fish splits an imported variable so named at colons. */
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

/** From the login shell's file name: zsh, bash, fish by name; sh, dash, ksh, mksh as posix; csh,
 * tcsh and anything else unsupported, because main's constant scripts are not written for them. */
export function shellFamily(shellPath: string): ShellFamily {
  const name = shellPath.slice(shellPath.lastIndexOf("/") + 1);
  if (name === "zsh" || name === "bash" || name === "fish") {
    return name;
  }
  return POSIX_SHELLS.has(name) ? "posix" : "unsupported";
}

/** The longest command line taken, in UTF-16 code units, as the settings field counts them. */
export const AGENT_COMMAND_MAX = 2000;

/** A piece of one argument: text as typed (quotes removed), a value, or the reader's home (a
 * leading `~`). */
export type CommandPart =
  | { kind: "text"; text: string }
  | { kind: "value"; name: CommandValueName }
  | { kind: "home" };

/** One argument: its parts, joined with nothing between them. */
export type CommandWord = readonly CommandPart[];

/** A piece of the program word, which holds no value (`readCommand` refuses one there). */
export type ProgramPart = Exclude<CommandPart, { kind: "value" }>;

/** An accepted line: the program and its arguments. */
export type CommandLine = { program: readonly ProgramPart[]; arguments: readonly CommandWord[] };

/** What a shell would read specially, by what it does there; the words module names each. */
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

/** Why a line is not saved. `text` is the construct as the reader typed it, for the sentence. */
export type CommandRefusal =
  | { kind: "multiline" }
  | { kind: "tooLong" }
  | { kind: "unclosed"; quote: "'" | '"' }
  | { kind: "special"; construct: SpecialConstruct; text: string }
  | { kind: "unknownPlaceholder"; name: string }
  /** An unquoted `=` that zsh may read as a program to look up: the argument's first character
   * (`start`), or a second unquoted `=` in it (`again`). `word` is the argument as typed, quotes
   * and all, so the sentence can rewrite it. */
  | { kind: "equals"; word: string; at: EqualsPlace }
  /** A program word holding `=`: a leading `NAME=value`, or any other `=`. `text` is the word as
   * typed, quotes and all, so the sentence's `env text program` is a line the reading takes. */
  | { kind: "assignment"; text: string }
  /** A program named by a path that is neither `/…` nor `~/…`. */
  | { kind: "relativeProgram"; word: string }
  | { kind: "programDash"; word: string }
  | { kind: "valueInProgram"; name: CommandValueName }
  | { kind: "emptyProgram" };

/** Where an `=` the reading refuses sits in its argument; see `readCommand`. */
export type EqualsPlace = "start" | "again";

/** What the window says about an accepted line without stopping Save. */
export type CommandNote =
  /** A `{name}` inside quotes that is no value: it stays as typed. */
  { kind: "literalBraces"; name: string } | { kind: "noPrompt" };

export type CommandReading =
  | { kind: "empty" }
  | {
      kind: "accepted";
      line: CommandLine;
      /** The program as sentences name it and the check asks about: its text, `~` as typed. */
      program: string;
      uses: ReadonlySet<CommandValueName>;
      notes: readonly CommandNote[];
    }
  | { kind: "refused"; refusals: readonly CommandRefusal[] };

const NAME_START = /^[A-Za-z_]$/u;
const NAME_CHARACTER = /^[A-Za-z0-9_]$/u;
const BLANKS: ReadonlySet<string> = new Set([" ", "\t"]);
const LINE_BREAK = /[\n\r]/u;
/** Control characters other than the tab and the two line breaks, which have their own rules. */
// oxlint-disable-next-line no-control-regex -- finding control characters is the point
const CONTROL = /^[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]$/u;
const OPERATOR_CHARACTERS: ReadonlySet<string> = new Set(["&", "|", ";", "<", ">"]);

/** The construct each single special character outside quotes is, the operators, `$`, `~`, `=`
 * and braces aside. */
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

/** The same for double quotes, `$` aside. */
const DOUBLE_QUOTED_SPECIALS: ReadonlyMap<string, SpecialConstruct> = new Map([
  ["`", "substitution"],
  ["\\", "backslash"],
  ["!", "history"],
]);

/** `{identifier}` at `at`, whatever the name, and where it ends; null when there is none. */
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

/** A run of operator characters, by what its first one does: a redirect wherever `<` or `>`
 * appears, so `2>&1` is one redirect and not a background `&`. */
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

/** What follows a `$`, as the refusal names it: `$NAME`, `${…}` to its brace, `$(`, or `$` and one
 * character. */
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

/** The word a scan is building: where it starts in the line, its parts, whether a quote opened it
 * (so an empty one is still an argument), whether anything but a quote has been seen in it, for
 * `=` and `~`, whether an unquoted `=` has been, and the first `=` refused in it, named once the
 * word ends (see `readCommand`). */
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

/** The program as sentences name it: its text, a home part written `~`. */
function programText(word: CommandWord): string {
  return word
    .map((part) => (part.kind === "text" ? part.text : part.kind === "home" ? "~" : ""))
    .join("");
}

/** The program word's own refusals: what `env` would read as something other than a program, and a
 * relative path (see the header). `typed` is the word as the line holds it. */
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

/** The reading of a line, and where in it each construct it refused was first met. */
type PlacedReading = { reading: CommandReading; places: ReadonlyMap<string, number> };

/** The key of a construct in `PlacedReading.places`. */
function placeKey(construct: SpecialConstruct, text: string): string {
  return JSON.stringify([construct, text]);
}

/** Reads the reader's line once, left to right; see the header for the grammar.
 *
 * Two shapes are refused for options a reader may set in zsh, which would read accepted text
 * otherwise (measured; `agent-command-shells.test.ts` runs zsh with both set): with `rc_quotes`,
 * `''` inside single quotes is one `'`, so `'it''s'` is `it's` to that zsh and `its` to every
 * other shell; and with `magic_equal_subst`, the text after an argument's first `=` is read as an
 * assignment's value, where an `=` starting the value or following any `:` in it is a program to
 * look up, so `a==ls` and `x=a:=ls` are `a=/bin/ls` and `x=a:/bin/ls`. A rule naming those
 * positions was tried and a verifier found the third (`:=`); the rule now is structural: an
 * argument holds at most one unquoted `=`, and never as its first character (where zsh looks the
 * word up with no option set), so there is no later `=` for the option to read. A second `=` goes
 * in quotes. So a `'` that opens right where another closed is refused, and so is an unquoted `=`
 * that starts a word or follows the word's first one. Every leading `=` is refused, which is wider
 * than zsh needs (it looks up only `=` and a name it finds), so the rule is one a reader can know
 * without knowing which names those are. */
export function readCommand(text: string): CommandReading {
  return readPlaced(text).reading;
}

/** Where in `text` the reading first refused `construct` written as `piece`: the index of its first
 * character, or null when the reading of `text` refuses no such thing. A refusal names its text
 * once however often the line holds it, and the same text elsewhere may not be refused at all (a
 * `$HOME` inside single quotes is text), so a sentence that offers to rewrite the refused text
 * finds it here, never by searching the line. */
export function refusedAt(text: string, construct: SpecialConstruct, piece: string): number | null {
  return readPlaced(text).places.get(placeKey(construct, piece)) ?? null;
}

function readPlaced(text: string): PlacedReading {
  const refusals = new Map<string, CommandRefusal>();
  const places = new Map<string, number>();
  const notes = new Map<string, CommandNote>();
  const words: CommandWord[] = [];
  /** The first word as typed, quotes and all. */
  let firstTyped = "";
  const uses = new Set<CommandValueName>();
  let word: OpenWord | null = null;
  let quote: "'" | '"' | null = null;
  let at = 0;
  /** Where the last single-quoted text closed, for `rc_quotes`. */
  let singleClosedAt = -1;

  const refuse = (refusal: CommandRefusal): void => {
    refusals.set(JSON.stringify(refusal), refusal);
  };
  /** `place` is where `piece` starts in the line: by default, where the scan is. */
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

  /** A `{name}` at `at`, in any context: a value, an unknown name (refused outside quotes, a note
   * inside), or false when there is no `{identifier}` there. */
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
    // A value in the program word is refused above, so the filter keeps every part.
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

/** One part of an argument as text: the values and the home are main's. */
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

/** The program `env` is handed: the program word with the home put in as text, nothing else done
 * to it. The run's first argument and the path the check after Save looks at are this one string,
 * so the file Settings names is the file the run starts. The check once expanded `~/` on its own
 * with `path.join`, which takes `..` and `.` off as text where the kernel follows each component:
 * `~/nope/../t` read as found and the run answered 127, and `~/link/../t` named one file while the
 * run started another (the fifth verifier's). */
export function programOf(line: CommandLine, home: string): string {
  return line.program.map((part) => (part.kind === "text" ? part.text : home)).join("");
}

/** The argument list main hands the login shell: the program, then each argument, every value and
 * the home put in as text. Pure: the values and the home are main's. */
export function argvOf(
  line: CommandLine,
  values: Readonly<Record<CommandValueName, string>>,
  home: string,
): [string, ...string[]] {
  const join = (word: CommandWord): string =>
    word.map((part) => partText(part, values, home)).join("");
  return [programOf(line, home), ...line.arguments.map(join)];
}

/** The longest `{label}`: herdr's agent-name rule, `[a-z][a-z0-9_-]{0,31}`. */
const LABEL_MAX = 32;
const NOT_LABEL = /[^a-z0-9]+/gu;

function labelWithin(prefix: string, slug: string, number: number): string {
  const tail = `-${number}`;
  const repository = slug.slice(0, LABEL_MAX - prefix.length - tail.length).replace(/-+$/u, "");
  return repository === "" ? `${prefix}${number}` : `${prefix}${repository}${tail}`;
}

/** `{label}`: the repository's name lower-cased, every run of other characters one `-`, trimmed,
 * cut so the whole is at most 32 characters, then `-` and the number; `pr-` in front when that
 * would not start with a letter. Safe as a herdr agent name or a tmux window name. */
export function commandLabel(pr: PullRequest): string {
  const slug = pr.repo
    .toLowerCase()
    .replaceAll(NOT_LABEL, "-")
    .replaceAll(/^-+|-+$/gu, "");
  const label = labelWithin("", slug, pr.number);
  return /^[a-z]/u.test(label) ? label : labelWithin("pr-", slug, pr.number);
}

/** `{label}` for one of the reader's branches: the repository's name and the branch's, each
 * slugged as `commandLabel` slugs, joined by `-` and cut to 32 characters, `branch-` in front when
 * that would not start with a letter. Not `repo:branch`, because `:` is no part of a herdr agent
 * name and is tmux's own separator between a session and a window. */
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
