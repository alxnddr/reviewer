import type { PullRequest } from "./pull-request";

// The command line a reader writes once in Settings for Review to run in their login shell, and
// the one reading of it: the preview and its problems in the window, and what main saves and hands
// the shell, all come from `readCommand`, so what the reader is shown and what runs cannot differ.
// Pure and node-free, because the renderer reads it too.
//
// **Placeholders, not shell variables or an argv.** The reader writes `{worktree}`, the vocabulary
// the two prompt rows above it in Settings already teach, and the preview shows each one as a
// boxed value that is one argument. Writing `"$REVIEWER_WORKTREE"` by hand works only for a reader
// who knows to quote it: unquoted, bash splits the worktree's path at "Application Support". A
// program and an argv with no shell is the safest shape and was turned down because the reader's
// aliases, functions, PATH, `&&` and pipes all live in their login shell, which is where the
// command runs.
//
// **Safety comes from the reference, not from the quoting.** A placeholder becomes a reference to
// an environment variable, `"$REVIEWER_TITLE"`, never the value: main sets the variable, and a
// variable's value is never read as shell syntax by zsh, bash or fish, whatever it holds. The
// script is the reader's own text and those references, nothing else. The quoting buys only that
// each reference is exactly one argument, never split at spaces or globbed. What this cannot hold:
// a line that itself hands a value to something that evaluates text evaluates it, as it would any
// variable, and that is the reader's line: `eval {title}`, `sh -c {title}`, and bash's
// `[[ {title} -eq 1 ]]`, whose arithmetic runs a `$(…)` inside the value (measured, bash 3.2).
//
// **One left-to-right scan with a stack of quoting contexts.** The top of the stack decides what a
// character does; the bottom is plain, the top level of the line.
//
// | Context | Character(s) | Does |
// |---|---|---|
// | plain-like (plain, `` `…` ``, `$(…)`) | `\` and the next character | copies both; an escaped `{` starts nothing, and `\{name}` gets its `}` escaped too |
// | plain-like | `'`, `"` | pushes single, double |
// | plain-like | `` ` `` | pops a backtick context, else pushes one |
// | plain-like | `$(` | pushes a substitution, closed by its matching `)`, parentheses counted |
// | plain-like | `$'` (zsh, bash) | pushes ANSI-C quoting, where `\'` does not close |
// | plain, top level | `#` starting a word | the rest of the line is a comment, copied as typed |
// | plain-like | `{name}` | `"$REVIEWER_NAME"` |
// | single | `'` | pops; nothing else is special (POSIX: no escapes) |
// | ANSI-C | `\` and the next character, `'` | copies both; pops |
// | single, ANSI-C | `{name}` | closes the quote, the reference, reopens it |
// | double | `\` and the next character | copies both |
// | double | `"` | pops |
// | double | `` ` ``, `$(` | pushes, as in plain |
// | double | `{name}` | `"` (close), the reference, `"` (reopen) |
// | any | `{name}` right after a `$`, or `{…}` that is no known name | copied as typed |
//
// Two tidy-ups keep the script readable: a close emitted straight after the quote that opened the
// string drops both, and a reopen straight before the quote that closes it drops both, so
// `"{worktree}"` is `"$REVIEWER_WORKTREE"` rather than `"""$REVIEWER_WORKTREE"""`, and `'{title}'`
// is `"$REVIEWER_TITLE"`. The reference itself is quoted, so the word stays one argument even when
// the value is empty. A quote preceded by `$` is never dropped: `$''` and `$"…"` mean other things.
// A stack not back to plain at the end of the line is refused, because the shell would refuse it.
//
// **Why the script is valid in zsh, bash and fish.** `"$VAR"` is one word, neither split nor
// globbed, in all three; adjacent quoted strings join into one word in all three. The scan never
// emits `${VAR}`, which fish lacks, and never a bare `$VAR`, after which zsh and fish would read a
// `[` as a subscript. fish 3.4 and later reads `$(…)` as a substitution in and out of double
// quotes, as the scan does, and reads `(…)` unquoted as one, where a placeholder gets the plain
// form, which is right there too. Where fish differs and the scan does not follow it: a backslash
// inside single quotes escapes `\` and `'` in fish, which is the `fishSingleQuoteBackslash` note;
// backticks are ordinary characters to fish, where a reference between them is still one word; and
// fish has no `$'…'`, which the scan reads as ANSI-C quoting only for zsh and bash, because dash
// has none either (measured: dash reads `$'a\'b'` as `$`, `'a\'`, `b'…` and fails).
//
// **What is left as typed.** `${worktree}` is the shell's own variable syntax, and stays so, with
// a note, because the reader may mean a variable of their own. A `\{title}` outside quotes is the
// reader's escape, written `\{title\}` in the script because zsh refuses `\{title}` with a parse
// error (the design had it copied as typed; the real zsh overruled it). In double quotes `\{` is no
// escape, and the shell keeps the backslash, as typed. A `{name}` that is not a value stays, with a
// note when it looks like a placeholder (`{worktre}`, `{TITLE}`): brace expansion (`{a,b}`),
// `find -exec {} +`, JSON and fish's `{$x}` must keep working. Inside single quotes there is no
// escape, so `'\{title}'` is a backslash and the value; and a jq object shorthand `'{title}'` is
// the value too, which the preview shows boxed.
//
// **Not modelled.** A `case` pattern's `)` inside `$(…)` closes the substitution early for the
// scan; a backtick inside a double-quoted string inside backticks closes the backticks for the
// shell and opens new ones for the scan; a `#` inside `$(…)` or backticks is a character to the
// scan; zsh with
// `interactive_comments` off reads `#` as a character (zsh 5.9 reads it as a comment under `-ic`,
// measured). Each of these can only misplace where a reference stands; none puts a value in the
// script.
//
// The words that explain each value live in the renderer (`lib/agent-command-words.ts`), not here:
// `never-submit.test.ts` reads every string literal under `src/shared/`, and help sentences have no
// business in that scan.

/** The values a command can name, as `{name}`. Each is set, as `variableOf(name)`, for every run;
 * an absent one is the empty string, so a script under `set -u` never trips. */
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
} as const satisfies { [Name in CommandValueName]: `REVIEWER_${Uppercase<Name>}` };

export type CommandVariable = (typeof VARIABLES)[CommandValueName];

export function variableOf(name: CommandValueName): CommandVariable {
  return VARIABLES[name];
}

export type ShellFamily = "zsh" | "bash" | "fish" | "posix" | "unsupported";

const POSIX_SHELLS: ReadonlySet<string> = new Set(["sh", "dash", "ksh", "mksh"]);

/** From the login shell's file name: zsh, bash, fish by name; sh, dash, ksh, mksh as posix; csh,
 * tcsh and anything else unsupported, because the script's quoting is not theirs. */
export function shellFamily(shellPath: string): ShellFamily {
  const name = shellPath.slice(shellPath.lastIndexOf("/") + 1);
  if (name === "zsh" || name === "bash" || name === "fish") {
    return name;
  }
  return POSIX_SHELLS.has(name) ? "posix" : "unsupported";
}

/** The longest command line taken, in UTF-16 code units, as the settings field counts them. */
export const AGENT_COMMAND_MAX = 2000;

export type CommandSegment =
  | { kind: "text"; text: string }
  | { kind: "value"; name: CommandValueName };

/** A quoting context's opener, as the "never closed" refusal names it. `$'…'` is named by its
 * quote. */
export type CommandOpener = "'" | '"' | "`" | "$(";

export type CommandProblem =
  | { kind: "multiline" }
  | { kind: "tooLong" }
  | { kind: "unclosed"; opener: CommandOpener }
  | { kind: "unknownPlaceholder"; name: string }
  | { kind: "shellVariable"; name: CommandValueName }
  | { kind: "noPrompt" }
  | { kind: "fishSingleQuoteBackslash" };

/** Whether a problem stops Save: the line would not run as shown. The rest are notes. */
export function refusesSave(problem: CommandProblem): boolean {
  switch (problem.kind) {
    case "multiline":
    case "tooLong":
    case "unclosed": {
      return true;
    }
    case "unknownPlaceholder":
    case "shellVariable":
    case "noPrompt":
    case "fishSingleQuoteBackslash": {
      return false;
    }
  }
}

export type CommandReading = {
  /** The reader's line cut into text and values, for the preview. */
  segments: readonly CommandSegment[];
  /** What the login shell is handed after `-ilc`. */
  script: string;
  /** The program the line starts, after any leading `NAME=value` words and a leading `cd <dir>`
   * followed by `&&` or `;` (the command already starts in the worktree, and "cd finished" names
   * nothing the reader recognises), when it is one plain word of `[A-Za-z0-9._/+@%:,~-]`; null
   * when it starts with anything else. */
  program: string | null;
  uses: ReadonlySet<CommandValueName>;
  problems: readonly CommandProblem[];
};

/** A string the scan is inside: where its text began in the script, and the opener the first
 * tidy-up may drop (empty when it must stay, as after a `$`). */
type QuoteFrame = { kind: "single" | "ansiC" | "double"; contentStart: number; opener: string };
type SubstitutionFrame = { kind: "substitution"; depth: number };
type BacktickFrame = { kind: "backtick" };
type Frame = QuoteFrame | SubstitutionFrame | BacktickFrame;

/** A top-level word or run of operator characters, for finding the program. */
type Token = { kind: "word"; text: string; plain: boolean } | { kind: "operator"; text: string };

/** The top-level word the scan is in: where it began, and whether it is still a plain word. */
type OpenWord = { start: number; plain: boolean };

type BracedName = { name: string; end: number };

const PROGRAM_CHARACTER = /^[A-Za-z0-9._/+@%:,~-]$/u;
const NAME_START = /^[A-Za-z_]$/u;
const NAME_CHARACTER = /^[A-Za-z0-9_]$/u;
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/u;
const BLANKS: ReadonlySet<string> = new Set([" ", "\t"]);
const OPERATOR_CHARACTERS: ReadonlySet<string> = new Set([";", "&", "|", "<", ">", "(", ")"]);
const LINE_BREAK = /[\n\r]/u;

function closeOf(frame: QuoteFrame): string {
  switch (frame.kind) {
    case "single":
    case "ansiC": {
      return "'";
    }
    case "double": {
      return '"';
    }
  }
}

function reopenOf(frame: QuoteFrame): string {
  switch (frame.kind) {
    case "single": {
      return "'";
    }
    case "ansiC": {
      return "$'";
    }
    case "double": {
      return '"';
    }
  }
}

function openerOf(frame: Frame): CommandOpener {
  switch (frame.kind) {
    case "single":
    case "ansiC": {
      return "'";
    }
    case "double": {
      return '"';
    }
    case "backtick": {
      return "`";
    }
    case "substitution": {
      return "$(";
    }
  }
}

/** `{identifier}` at `at`, whatever the name: the caller decides whether it is a value. */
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

/** The program a line's top-level tokens start, per `CommandReading.program`. */
function programOf(tokens: readonly Token[]): string | null {
  let at = 0;
  for (;;) {
    while (tokens[at]?.kind === "word" && ASSIGNMENT.test(tokens[at]?.text ?? "")) {
      at += 1;
    }
    const first = tokens[at];
    const target = tokens[at + 1];
    const then = tokens[at + 2];
    const leadingCd =
      first?.kind === "word" &&
      first.text === "cd" &&
      target?.kind === "word" &&
      then?.kind === "operator" &&
      (then.text === "&&" || then.text === ";");
    if (!leadingCd) {
      return first?.kind === "word" && first.plain ? first.text : null;
    }
    at += 3;
  }
}

function problemKey(problem: CommandProblem): string {
  return JSON.stringify(problem);
}

/** Reads the reader's line once, left to right; see the header for the rules. */
export function readCommand(text: string, shell: ShellFamily): CommandReading {
  const stack: Frame[] = [];
  const segments: CommandSegment[] = [];
  const tokens: Token[] = [];
  const uses = new Set<CommandValueName>();
  const notes = new Map<string, CommandProblem>();
  const readsAnsiC = shell === "zsh" || shell === "bash";
  let script = "";
  let word: OpenWord | null = null;
  let afterDollar = false;
  let at = 0;

  const note = (problem: CommandProblem): void => {
    notes.set(problemKey(problem), problem);
  };

  const pushText = (piece: string): void => {
    const last = segments.at(-1);
    if (last?.kind === "text") {
      last.text += piece;
    } else {
      segments.push({ kind: "text", text: piece });
    }
  };

  /** Copies `length` characters of the reader's text into the script and the preview. */
  const copy = (length: number): void => {
    const piece = text.slice(at, at + length);
    script += piece;
    pushText(piece);
    afterDollar = length === 1 && piece === "$";
    at += length;
  };

  const endWord = (end: number): void => {
    if (word !== null) {
      tokens.push({ kind: "word", text: text.slice(word.start, end), plain: word.plain });
      word = null;
    }
  };

  /** A placeholder at `at`, emitted for the context on top; false when there is none there. */
  const placeholder = (top: Frame | undefined): boolean => {
    const braced = bracedNameAt(text, at);
    if (braced === null) {
      return false;
    }
    const name = valueNamed(braced.name);
    if (afterDollar) {
      if (name !== null) {
        note({ kind: "shellVariable", name });
      }
      return false;
    }
    if (name === null) {
      note({ kind: "unknownPlaceholder", name: braced.name });
      return false;
    }
    const reference = `"$${variableOf(name)}"`;
    uses.add(name);
    segments.push({ kind: "value", name });
    at = braced.end;
    afterDollar = false;
    if (top === undefined || top.kind === "backtick" || top.kind === "substitution") {
      script += reference;
      return true;
    }
    if (script.length === top.contentStart && top.opener !== "") {
      script = script.slice(0, -top.opener.length);
    } else {
      script += closeOf(top);
    }
    script += reference;
    if (text[at] === closeOf(top)) {
      pushText(closeOf(top));
      at += 1;
      stack.pop();
    } else {
      script += reopenOf(top);
      top.contentStart = script.length;
      top.opener = reopenOf(top);
    }
    return true;
  };

  /** A backslash and the character it escapes. An escaped placeholder, `\{title}`, also gets its
   * `}` escaped in the script: zsh refuses a line holding `\{title}` (measured, zsh 5.9: "parse
   * error near `}`"), and `\{title\}` is the literal `{title}` the reader asked for in zsh, bash
   * and dash (measured) and fish (inferred, from its escapes). The preview keeps the reader's
   * spelling. */
  const escape = (): void => {
    const escaped = bracedNameAt(text, at + 1);
    if (escaped === null) {
      copy(at + 1 < text.length ? 2 : 1);
      return;
    }
    const piece = text.slice(at, escaped.end);
    script += `${piece.slice(0, -1)}\\}`;
    pushText(piece);
    afterDollar = false;
    at = escaped.end;
  };

  const pushQuote = (kind: QuoteFrame["kind"], length: number): void => {
    const opener = afterDollar ? "" : text.slice(at, at + length);
    copy(length);
    stack.push({ kind, contentStart: script.length, opener });
  };

  /** One step in plain, a backtick substitution or a `$(…)`; the three differ only in what
   * closes them. */
  const plainStep = (top: BacktickFrame | SubstitutionFrame | undefined): void => {
    const character = text[at] ?? "";
    const next = text[at + 1] ?? "";
    if (top === undefined) {
      if (BLANKS.has(character)) {
        endWord(at);
        copy(1);
        return;
      }
      if (OPERATOR_CHARACTERS.has(character)) {
        endWord(at);
        const last = tokens.at(-1);
        const joins = last?.kind === "operator" && OPERATOR_CHARACTERS.has(text[at - 1] ?? "");
        if (joins) {
          last.text += character;
        } else {
          tokens.push({ kind: "operator", text: character });
        }
        copy(1);
        return;
      }
      if (character === "#" && word === null) {
        copy(text.length - at);
        return;
      }
      if (word === null) {
        word = { start: at, plain: true };
      }
      // Only the top level is looked at: every way into a quote or a substitution starts with a
      // character outside the set (`'`, `"`, `` ` ``, `$`), so a word that enters one is already
      // not plain.
      if (!PROGRAM_CHARACTER.test(character)) {
        word.plain = false;
      }
    }
    if (character === "\\") {
      escape();
    } else if (character === "'") {
      pushQuote("single", 1);
    } else if (character === '"') {
      pushQuote("double", 1);
    } else if (character === "`") {
      if (top?.kind === "backtick") {
        stack.pop();
      } else {
        stack.push({ kind: "backtick" });
      }
      copy(1);
    } else if (character === "$" && next === "(") {
      copy(2);
      stack.push({ kind: "substitution", depth: 0 });
    } else if (character === "$" && next === "'" && readsAnsiC) {
      pushQuote("ansiC", 2);
    } else if (top?.kind === "substitution" && character === "(") {
      top.depth += 1;
      copy(1);
    } else if (top?.kind === "substitution" && character === ")") {
      if (top.depth === 0) {
        stack.pop();
      } else {
        top.depth -= 1;
      }
      copy(1);
    } else if (!placeholder(top)) {
      copy(1);
    }
  };

  const quoteStep = (top: QuoteFrame): void => {
    const character = text[at] ?? "";
    const next = text[at + 1] ?? "";
    if (top.kind === "single") {
      if (character === "'") {
        stack.pop();
        copy(1);
        return;
      }
      if (
        shell === "fish" &&
        character === "\\" &&
        (next === "\\" ||
          next === "'" ||
          valueNamed(bracedNameAt(text, at + 1)?.name ?? "") !== null)
      ) {
        note({ kind: "fishSingleQuoteBackslash" });
      }
      if (!placeholder(top)) {
        copy(1);
      }
      return;
    }
    if (character === "\\") {
      copy(next === "" ? 1 : 2);
    } else if (character === closeOf(top)) {
      stack.pop();
      copy(1);
    } else if (top.kind === "double" && character === "`") {
      stack.push({ kind: "backtick" });
      copy(1);
    } else if (top.kind === "double" && character === "$" && next === "(") {
      copy(2);
      stack.push({ kind: "substitution", depth: 0 });
    } else if (!placeholder(top)) {
      copy(1);
    }
  };

  while (at < text.length) {
    const top = stack.at(-1);
    if (top === undefined || top.kind === "backtick" || top.kind === "substitution") {
      plainStep(top);
    } else {
      quoteStep(top);
    }
  }
  endWord(text.length);

  const refusals: CommandProblem[] = [];
  if (LINE_BREAK.test(text)) {
    refusals.push({ kind: "multiline" });
  }
  if (text.length > AGENT_COMMAND_MAX) {
    refusals.push({ kind: "tooLong" });
  }
  const unclosed = stack.at(-1);
  if (unclosed !== undefined) {
    refusals.push({ kind: "unclosed", opener: openerOf(unclosed) });
  }
  const handsOverPrompt =
    uses.has("prompt") || uses.has("prompt_file") || text.includes("REVIEWER_PROMPT");
  if (text.trim() !== "" && !handsOverPrompt) {
    note({ kind: "noPrompt" });
  }

  return {
    segments,
    script,
    program: programOf(tokens),
    uses,
    problems: [...refusals, ...notes.values()],
  };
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
