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
// variable's value is never read as shell syntax by zsh, bash, fish or a POSIX sh, whatever it
// holds. The script is the reader's own text and those references, nothing else. The quoting buys
// only that each reference is exactly one argument, never split at spaces or globbed. What this
// cannot hold: a line that itself hands a value to something that evaluates text evaluates it, as
// it would any variable, and that is the reader's line: `eval {title}`, `sh -c {title}`, and any
// context that reads a value as a number, where bash and ksh evaluate it as arithmetic and run a
// `$(…)` written in a subscript, `a[$(…)]`. In bash that is `[[ {title} -eq 1 ]]` and `let`; in
// ksh also `[ {title} -eq 1 ]`, `test` and `printf %d {title}`. Measured with bash 3.2 and ksh93,
// where zsh and dash ran none of them; a scan cannot see which program will read a value as a
// number, so the README says it to the reader instead.
//
// **The invariant: a reference is emitted only where the scan knows how every one of the reader's
// shells reads that spot.** The scan follows the line through the contexts in the table further
// down, which it models the way zsh, bash, dash, ksh and sh read them, held against those shells
// by `agent-command-shells.test.ts`: for every line of a generated family the scan accepts, each
// value reaches its command as exactly its bytes, with hostile values, and nothing in a value
// runs. At the first construct it does not model, or models differently from one of the shells,
// it stops following: the rest of the line is copied as typed, and a placeholder in it is a
// problem that stops Save (`unfollowed`), whose sentence says to move that part into a script and
// pass the value to it as an argument. A refusal the reader can act on is the price of never
// guessing. A scan that is almost right emits a reference into a context it misjudged, where the
// value is split and globbed: a `case` pattern's `)` inside `$(…)` once ended the scan's
// substitution early, and dash turned a title of `/*` into the root directory's listing.
//
// | Where the scan stops following | Why |
// |---|---|
// | `case` starting a word inside `$(…)` | its pattern's `)` closes nothing, where the scan counts parentheses |
// | `#` starting a word inside `$(…)` or backticks | a comment there runs to the end of the line, the closing `)` or backtick included |
// | `$((`, `((`, `$[` | arithmetic, which evaluates a value; and `$((` may be `$(` and a subshell |
// | `${` that is not `${name}`, `${1}` or `${@}` | quoting inside `${…}` differs by operator and by shell |
// | `<<` | a here-document, whose body would be the next lines, and there are none |
// | `<<<` and `$'`, outside zsh and bash | dash and fish read them as other things, and `sh` may be dash or bash |
// | inside backticks, `\` before `\`, `` ` ``, `$` or `"`; a backtick inside a quote or a `$(…)` there | the shell finds the end of backtick text and unescapes it before it parses it, so these mean one thing to the scan and another to the shell |
// | in fish, `\` right before a placeholder inside single quotes | fish would read the quote the scan closes there as escaped |
//
// **Words that read a value's text.** Three expansions take a whole word, its quoted parts
// included, so a value in that word is read as more than text even though its quoting is known. A
// placeholder that shares a word with one is a problem that stops Save too (`sharesWord`): an
// unquoted `~` before it with no `/` between (zsh and ksh read `~"$V"` as the home of the user the
// value names), an unquoted `=` starting the word (zsh looks the word up as a program), and an
// unquoted `{` or `}` anywhere in the word (ksh brace-expands after the value is in, so a value's
// braces and commas change the expansion). All three measured.
//
// **One left-to-right scan with a stack of quoting contexts.** The top of the stack decides what a
// character does; the bottom is plain, the top level of the line.
//
// | Context | Character(s) | Does |
// |---|---|---|
// | plain-like (plain, `` `…` ``, `$(…)`) | `\` and the next character | copies both; an escaped `{` starts nothing, and `\{name}` gets its `}` escaped too |
// | plain-like | `'`, `"`, `$"` | pushes single, double, double |
// | plain-like | `` ` `` | pops a backtick context, else pushes one |
// | plain-like | `$(` | pushes a substitution, closed by its matching `)`, parentheses counted |
// | plain-like | `$'` (zsh, bash) | pushes ANSI-C quoting, where `\'` does not close |
// | plain-like | `<<<` (zsh, bash) | one operator, a here-string |
// | plain, top level | `#` starting a word | the rest of the line is a comment, copied as typed |
// | plain-like | `{name}` | `"$REVIEWER_NAME"` |
// | plain-like, double | `${name}`, `${1}`, `${@}` | copied as typed |
// | single | `'` | pops; nothing else is special (POSIX: no escapes) |
// | single, fish | `\\`, `\'` | copies both: fish's two escapes inside single quotes |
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
// **Why the script is valid in zsh, bash, fish and sh.** `"$VAR"` is one word, neither split nor
// globbed, in all of them; adjacent quoted strings join into one word in all of them. The scan
// never emits `${VAR}`, which fish lacks, and never a bare `$VAR`, after which zsh and fish would
// read a `[` as a subscript. fish 3.4 and later reads `$(…)` as a substitution in and out of double
// quotes, as the scan does, and reads `(…)` unquoted as one, where a placeholder gets the plain
// form, which is right there too. fish's backticks are ordinary characters, where a reference
// between them is still one word. The fish rows are written from fish's documentation and not run:
// this machine has no fish (the property test skips it).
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
// **Outside the model.** The scan reads the line as the shells' default grammar reads it. An alias
// is expanded before the shell reads the rest of its line, and the scan sees only the line, so an
// alias whose text leaves a quote open is the reader's own. zsh with `interactive_comments` off
// reads a top-level `#` as a character where the scan reads a comment; the scan copies the rest of
// the line as typed, so no reference is emitted there either way (zsh 5.9 reads a comment under
// `-ic`, measured).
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

/** Where the scan stops following the line: the header's table, in order. */
export const UNFOLLOWED_CONSTRUCTS = [
  "case",
  "comment",
  "arithmetic",
  "parameter",
  "hereDocument",
  "hereString",
  "ansiC",
  "backtickEscape",
  "nestedBacktick",
  "fishSingleQuoteEscape",
] as const;
export type UnfollowedConstruct = (typeof UNFOLLOWED_CONSTRUCTS)[number];

/** The expansions that read a whole word, a value in it included: the header's "Words that read a
 * value's text". */
export const WORD_EXPANSIONS = ["tilde", "equals", "braces"] as const;
export type WordExpansion = (typeof WORD_EXPANSIONS)[number];

export type CommandProblem =
  | { kind: "multiline" }
  | { kind: "tooLong" }
  | { kind: "unclosed"; opener: CommandOpener }
  /** The first placeholder after the spot where the scan stopped following the line. */
  | { kind: "unfollowed"; construct: UnfollowedConstruct; name: CommandValueName }
  /** The first placeholder in a word that `expansion` reads whole. */
  | { kind: "sharesWord"; expansion: WordExpansion; name: CommandValueName }
  | { kind: "unknownPlaceholder"; name: string }
  | { kind: "shellVariable"; name: CommandValueName }
  | { kind: "noPrompt" }
  | { kind: "fishSingleQuoteBackslash" };

/** Whether a problem stops Save: the line would not run as shown. The rest are notes. */
export function refusesSave(problem: CommandProblem): boolean {
  switch (problem.kind) {
    case "multiline":
    case "tooLong":
    case "unclosed":
    case "unfollowed":
    case "sharesWord": {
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

/** The word a plain-like context is in, for the header's "Words that read a value's text": whether
 * the next character starts a word, which of the three expansions the word holds so far, and its
 * first placeholder. */
type WordState = {
  atStart: boolean;
  tilde: boolean;
  equals: boolean;
  braces: boolean;
  placeholder: CommandValueName | null;
};

/** A string the scan is inside: where its text began in the script, and the opener the first
 * tidy-up may drop (empty when it must stay, as after a `$`). */
type QuoteFrame = { kind: "single" | "ansiC" | "double"; contentStart: number; opener: string };
type SubstitutionFrame = { kind: "substitution"; depth: number; word: WordState };
type BacktickFrame = { kind: "backtick"; word: WordState };
type PlainFrame = SubstitutionFrame | BacktickFrame;
type Frame = QuoteFrame | PlainFrame;

/** A top-level word or run of operator characters, for finding the program. */
type Token = { kind: "word"; text: string; plain: boolean } | { kind: "operator"; text: string };

/** The top-level word the scan is in: where it began, and whether it is still a plain word. */
type OpenWord = { start: number; plain: boolean };

type BracedName = { name: string; end: number };

const PROGRAM_CHARACTER = /^[A-Za-z0-9._/+@%:,~-]$/u;
const NAME_START = /^[A-Za-z_]$/u;
const NAME_CHARACTER = /^[A-Za-z0-9_]$/u;
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/u;
/** `${name}`, `${12}` and the one-character special parameters: the `${…}` forms the scan reads,
 * because nothing inside them is quoting. */
const PLAIN_PARAMETER = /^\$\{(?:([A-Za-z_][A-Za-z0-9_]*)|[0-9]+|[-@*#?$!])\}/u;
const BLANKS: ReadonlySet<string> = new Set([" ", "\t"]);
const OPERATOR_CHARACTERS: ReadonlySet<string> = new Set([";", "&", "|", "<", ">", "(", ")"]);
/** What a backslash inside backticks escapes for the shell's first pass over them. */
const BACKTICK_ESCAPED: ReadonlySet<string> = new Set(["\\", "`", "$", '"']);
const LINE_BREAK = /[\n\r]/u;
const CASE_KEYWORD = "case";

function freshWord(): WordState {
  return { atStart: true, tilde: false, equals: false, braces: false, placeholder: null };
}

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

function isPlainFrame(frame: Frame | undefined): frame is PlainFrame {
  return frame?.kind === "substitution" || frame?.kind === "backtick";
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

/** The value a placeholder at `at` names, or null when there is none there. */
function valueAt(text: string, at: number): CommandValueName | null {
  const braced = bracedNameAt(text, at);
  return braced === null ? null : valueNamed(braced.name);
}

/** The first placeholder in `text` from `from` on, a `${name}` aside, or null. */
function firstValueFrom(text: string, from: number): CommandValueName | null {
  for (let at = from; at < text.length; at += 1) {
    const name = text[at - 1] === "$" ? null : valueAt(text, at);
    if (name !== null) {
      return name;
    }
  }
  return null;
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
  const refusals = new Map<string, CommandProblem>();
  const notes = new Map<string, CommandProblem>();
  const readsBashQuoting = shell === "zsh" || shell === "bash";
  const topWord = freshWord();
  let script = "";
  let word: OpenWord | null = null;
  let afterDollar = false;
  let stopped = false;
  let at = 0;

  const refuse = (problem: CommandProblem): void => {
    refusals.set(problemKey(problem), problem);
  };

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

  /** The word a placeholder at the top of the stack belongs to: the innermost plain-like
   * context's, since a quote is part of the word it sits in. */
  const wordOfTop = (): WordState => {
    for (let index = stack.length - 1; index >= 0; index -= 1) {
      const frame = stack[index];
      if (isPlainFrame(frame)) {
        return frame.word;
      }
    }
    return topWord;
  };

  /** A word ends: a placeholder in it beside a brace is refused; the next character starts the
   * next word. */
  const closeWord = (state: WordState): void => {
    if (state.braces && state.placeholder !== null) {
      refuse({ kind: "sharesWord", expansion: "braces", name: state.placeholder });
    }
    Object.assign(state, freshWord());
  };

  const inBackticks = (): boolean => stack.some((frame) => frame.kind === "backtick");

  /** The scan stops following the line at `at`: see the header's invariant. */
  const stop = (construct: UnfollowedConstruct): void => {
    for (const frame of stack) {
      if (isPlainFrame(frame)) {
        closeWord(frame.word);
      }
    }
    closeWord(topWord);
    if (word !== null) {
      word.plain = false;
    }
    endWord(at);
    const name = firstValueFrom(text, at);
    if (name !== null) {
      refuse({ kind: "unfollowed", construct, name });
    }
    copy(text.length - at);
    stopped = true;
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
    const owner = wordOfTop();
    if (owner.tilde) {
      refuse({ kind: "sharesWord", expansion: "tilde", name });
    }
    if (owner.equals) {
      refuse({ kind: "sharesWord", expansion: "equals", name });
    }
    owner.placeholder ??= name;
    const reference = `"$${variableOf(name)}"`;
    uses.add(name);
    segments.push({ kind: "value", name });
    at = braced.end;
    afterDollar = false;
    if (top === undefined || isPlainFrame(top)) {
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

  /** `${name}` and its kin at `at`, copied whole, with a note for a value's name. Any other `${`
   * has stopped the scan before it gets here (`expansionStop`); were one to arrive, its `$` alone
   * is copied and the scan goes on as before. */
  const plainParameter = (): void => {
    const found = PLAIN_PARAMETER.exec(text.slice(at));
    if (found === null) {
      copy(1);
      return;
    }
    const name = valueNamed(found[1] ?? "");
    if (name !== null) {
      note({ kind: "shellVariable", name });
    }
    copy(found[0].length);
  };

  /** Where the scan stops following, for a character in a context where `$((`, `$[` and `${`
   * work (plain-like and double), or null. */
  const expansionStop = (): UnfollowedConstruct | null => {
    if (text.startsWith("$((", at) || text.startsWith("$[", at)) {
      return "arithmetic";
    }
    if (text.startsWith("${", at) && PLAIN_PARAMETER.exec(text.slice(at)) === null) {
      return "parameter";
    }
    return null;
  };

  /** Where the scan stops following inside backticks, for any context there, or null. */
  const backtickStop = (top: Frame | undefined): UnfollowedConstruct | null => {
    if (!inBackticks()) {
      return null;
    }
    const character = text[at] ?? "";
    if (character === "\\" && BACKTICK_ESCAPED.has(text[at + 1] ?? "")) {
      return "backtickEscape";
    }
    return character === "`" && top?.kind !== "backtick" ? "nestedBacktick" : null;
  };

  /** Where the scan stops following, for the character at `at` in a plain-like context. */
  const plainStop = (top: PlainFrame | undefined, state: WordState): UnfollowedConstruct | null => {
    const character = text[at] ?? "";
    if (text.startsWith("((", at)) {
      return "arithmetic";
    }
    if (text.startsWith("<<<", at)) {
      return readsBashQuoting ? null : "hereString";
    }
    if (text.startsWith("<<", at)) {
      return "hereDocument";
    }
    if (text.startsWith("$'", at) && !readsBashQuoting) {
      return "ansiC";
    }
    if (top !== undefined && state.atStart && character === "#") {
      return "comment";
    }
    const caseEnd = text[at + CASE_KEYWORD.length];
    if (
      top?.kind === "substitution" &&
      state.atStart &&
      text.startsWith(CASE_KEYWORD, at) &&
      (caseEnd === undefined || BLANKS.has(caseEnd))
    ) {
      return "case";
    }
    return expansionStop() ?? backtickStop(top);
  };

  /** A blank or an operator character: the end of a word, in any plain-like context. A
   * here-string's `<<<` is one operator. */
  const boundaryStep = (top: PlainFrame | undefined, state: WordState): void => {
    const character = text[at] ?? "";
    closeWord(state);
    if (top === undefined) {
      endWord(at);
    }
    if (BLANKS.has(character)) {
      copy(1);
      return;
    }
    const length = text.startsWith("<<<", at) ? 3 : 1;
    if (top === undefined) {
      const last = tokens.at(-1);
      const joins = last?.kind === "operator" && OPERATOR_CHARACTERS.has(text[at - 1] ?? "");
      const operator = text.slice(at, at + length);
      if (joins) {
        last.text += operator;
      } else {
        tokens.push({ kind: "operator", text: operator });
      }
    }
    if (top?.kind === "substitution" && character === "(") {
      top.depth += 1;
    } else if (top?.kind === "substitution" && character === ")") {
      if (top.depth === 0) {
        stack.pop();
      } else {
        top.depth -= 1;
      }
    }
    copy(length);
  };

  /** One step in plain, a backtick substitution or a `$(…)`; the three differ only in what
   * closes them. */
  const plainStep = (top: PlainFrame | undefined): void => {
    const state = top?.word ?? topWord;
    const construct = plainStop(top, state);
    if (construct !== null) {
      stop(construct);
      return;
    }
    const character = text[at] ?? "";
    const next = text[at + 1] ?? "";
    if (BLANKS.has(character) || OPERATOR_CHARACTERS.has(character)) {
      boundaryStep(top, state);
      return;
    }
    if (top === undefined) {
      if (character === "#" && state.atStart) {
        copy(text.length - at);
        return;
      }
      word ??= { start: at, plain: true };
      // Only the top level is looked at: every way into a quote or a substitution starts with a
      // character outside the set (`'`, `"`, `` ` ``, `$`), so a word that enters one is already
      // not plain.
      if (!PROGRAM_CHARACTER.test(character)) {
        word.plain = false;
      }
    }
    if (character === "=" && state.atStart) {
      state.equals = true;
    } else if (character === "~") {
      state.tilde = true;
    } else if (character === "/") {
      state.tilde = false;
    }
    state.atStart = false;
    if (character === "\\") {
      escape();
    } else if (character === "'") {
      pushQuote("single", 1);
    } else if (character === '"') {
      pushQuote("double", 1);
    } else if (character === "`") {
      if (top?.kind === "backtick") {
        closeWord(top.word);
        stack.pop();
      } else {
        stack.push({ kind: "backtick", word: freshWord() });
      }
      copy(1);
    } else if (character === "$" && next === "(") {
      copy(2);
      stack.push({ kind: "substitution", depth: 0, word: freshWord() });
    } else if (character === "$" && next === "'") {
      pushQuote("ansiC", 2);
    } else if (character === "$" && next === "{") {
      plainParameter();
    } else if (!placeholder(top)) {
      if (character === "{" || character === "}") {
        state.braces = true;
      }
      copy(1);
    }
  };

  /** Where the scan stops following, for the character at `at` inside a quote. */
  const quoteStop = (top: QuoteFrame): UnfollowedConstruct | null => {
    const inBacktick = backtickStop(top);
    if (inBacktick !== null) {
      return inBacktick;
    }
    if (top.kind === "double") {
      return expansionStop();
    }
    const fishEscape =
      shell === "fish" &&
      top.kind === "single" &&
      text[at] === "\\" &&
      valueAt(text, at + 1) !== null;
    return fishEscape ? "fishSingleQuoteEscape" : null;
  };

  const quoteStep = (top: QuoteFrame): void => {
    const construct = quoteStop(top);
    if (construct !== null) {
      stop(construct);
      return;
    }
    const character = text[at] ?? "";
    const next = text[at + 1] ?? "";
    if (top.kind === "single") {
      if (character === "'") {
        stack.pop();
        copy(1);
        return;
      }
      if (shell === "fish" && character === "\\" && (next === "\\" || next === "'")) {
        note({ kind: "fishSingleQuoteBackslash" });
        copy(2);
        return;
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
      stack.push({ kind: "backtick", word: freshWord() });
      copy(1);
    } else if (top.kind === "double" && character === "$" && next === "(") {
      copy(2);
      stack.push({ kind: "substitution", depth: 0, word: freshWord() });
    } else if (top.kind === "double" && character === "$" && next === "{") {
      plainParameter();
    } else if (!placeholder(top)) {
      copy(1);
    }
  };

  while (at < text.length) {
    const top = stack.at(-1);
    if (top === undefined || isPlainFrame(top)) {
      plainStep(top);
    } else {
      quoteStep(top);
    }
  }
  endWord(text.length);
  closeWord(topWord);

  const problems: CommandProblem[] = [];
  if (LINE_BREAK.test(text)) {
    problems.push({ kind: "multiline" });
  }
  if (text.length > AGENT_COMMAND_MAX) {
    problems.push({ kind: "tooLong" });
  }
  const unclosed = stack.at(-1);
  if (!stopped && unclosed !== undefined) {
    problems.push({ kind: "unclosed", opener: openerOf(unclosed) });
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
    problems: [...problems, ...refusals.values(), ...notes.values()],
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
