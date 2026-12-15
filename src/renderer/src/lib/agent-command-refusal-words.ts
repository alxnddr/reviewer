import {
  AGENT_COMMAND_MAX,
  argvOf,
  COMMAND_VALUES,
  type CommandNote,
  type CommandRefusal,
  type CommandValueName,
  type EqualsPlace,
  type SpecialConstruct,
} from "../../../shared/agent-command";
import { readCommand, refusedAt } from "../../../shared/agent-command-read";
import type {
  AgentCommandStatus,
  LineRefusal,
  LoginShell,
  ProposeRefusal,
} from "../../../shared/agent-command-ipc";
import { GITHUB_SETTINGS_PLACE } from "./github-failure-message";

// Help sentences live in the renderer, not shared/: never-submit.test.ts scans every string literal under src/shared/.
export function refusalSentence(refusal: CommandRefusal, line: string): string {
  const advice = neighbourAdvice(quotesAdvised(refusal), line);
  const bare = bareSentence(refusal, line);
  return advice === "" ? bare : `${bare} ${advice}`;
}

function bareSentence(refusal: CommandRefusal, line: string): string {
  switch (refusal.kind) {
    case "multiline":
      return "One line only. Put a longer script in a file and name the file here.";
    case "tooLong":
      return `${AGENT_COMMAND_MAX} characters at most.`;
    case "unclosed":
      return refusal.quote === "'"
        ? "A ' is opened and never closed. Close it; to pass a ' itself, put it in double quotes, as in \"it's\"."
        : 'A " is opened and never closed. Close it; to pass a " itself, put it in single quotes, as in \'say "hi"\'.';
    case "special":
      return specialSentence(refusal.construct, refusal.text, line);
    case "unknownPlaceholder":
      return `{${refusal.name}} isn't one of Reviewer's values; All values lists them. To pass the braces as text, put them in quotes.`;
    case "equals":
      return equalsSentence(refusal.word, refusal.at);
    case "assignment":
      return /^[A-Za-z_][A-Za-z0-9_]*=/u.test(refusal.text)
        ? `${refusal.text} sets a variable in a shell, and Reviewer reads no shell line. To set one for your program, start with env: env ${refusal.text} your-program …`
        : `The line has to start with a program, and a program's name can't hold =.`;
    case "relativeProgram":
      return `Your command starts in the pull request's folder, so ${refusal.word} would be the pull request author's file of that name. Name a program on your PATH, or give its full path, starting with / or ~/.`;
    case "programDash":
      return `The line has to start with a program, and ${refusal.word} starts with -. Put your program first and ${refusal.word} after it; for a program whose own name starts with -, give its full path, starting with / or ~/.`;
    case "valueInProgram":
      return `The line has to start with a program of yours, not {${refusal.name}}. Name your program first and pass {${refusal.name}} to it.`;
    case "emptyProgram":
      return "The line has to start with a program, and the first argument is empty. Take out the empty quotes, or put your program's name inside them.";
  }
}

const HOME_VARIABLE = /^\$\{?HOME\}?$/u;

const STAND_IN_HOME = "/home-of-the-reader";
const STAND_IN_VALUES = Object.fromEntries(
  COMMAND_VALUES.map((name) => [name, `<${name}>`]),
) as Record<CommandValueName, string>;

function meaningOf(line: string): string[] | null {
  const reading = readCommand(line);
  return reading.kind === "accepted" ? argvOf(reading.line, STAND_IN_VALUES, STAND_IN_HOME) : null;
}

type Replacement = { start: number; end: number; text: string };

type Rewrite = { typed: string; rewrite: string };

function replaced(line: string, { start, end, text }: Replacement): string {
  return `${line.slice(0, start)}${text}${line.slice(end)}`;
}

// A rewrite is offered only when the rewritten line hands the program the same argv.
function checkedRewrite(
  line: string,
  meant: readonly string[] | null,
  tries: readonly Replacement[],
): Rewrite | null {
  if (meant === null) {
    return null;
  }
  const found = tries.find(
    (each) => JSON.stringify(meaningOf(replaced(line, each))) === JSON.stringify(meant),
  );
  return found === undefined
    ? null
    : { typed: line.slice(found.start, found.end), rewrite: found.text };
}

function homeRewrite(line: string, variable: string): Rewrite | null {
  const at = refusedAt(line, "variable", variable);
  if (at === null) {
    return null;
  }
  const after = at + variable.length;
  const meant = meaningOf(replaced(line, { start: at, end: after, text: STAND_IN_HOME }));
  const close = line.indexOf('"', after);
  const quoted = line[at - 1] === '"' && close !== -1 ? { start: at - 1, end: close + 1 } : null;
  const bareEnd = after + (/^[^ \t'"]*/u.exec(line.slice(after))?.[0].length ?? 0);
  const spans = [
    ...(quoted === null ? [] : [{ ...quoted, rest: line.slice(after, close) }]),
    { start: at, end: bareEnd, rest: line.slice(after, bareEnd) },
  ];
  const tries = spans.flatMap(({ start, end, rest }) => {
    return homeTexts(rest).map((text) => ({ start, end, text }));
  });
  return checkedRewrite(line, meant, tries);
}

function homeTexts(rest: string): string[] {
  if (rest === "") {
    return ["~"];
  }
  return rest.startsWith("/") ? [`~${rest}`, `~/"${rest.slice(1)}"`] : [];
}

const ESCAPED_PLACEHOLDER = /\\\{([A-Za-z_][A-Za-z0-9_]*)\\?\}|\{([A-Za-z_][A-Za-z0-9_]*)\\\}/gu;

const BRACES_STAND_IN = "QQbracesQQ";

type EscapedValue = { name: CommandValueName; start: number; end: number };

function escapedValueAt(
  line: string,
  construct: SpecialConstruct,
  text: string,
): EscapedValue | null {
  const at = refusedAt(line, construct, text);
  if (at === null) {
    return null;
  }
  for (const found of line.matchAll(ESCAPED_PLACEHOLDER)) {
    const start = found.index;
    const end = start + found[0].length;
    const name = COMMAND_VALUES.find((value) => value === (found[1] ?? found[2]));
    if (start <= at && at < end && name !== undefined) {
      return { name, start, end };
    }
  }
  return null;
}

function bracesRewrite(line: string, escaped: EscapedValue): Rewrite | null {
  const { name, start, end } = escaped;
  const meant = meaningOf(replaced(line, { start, end, text: BRACES_STAND_IN }));
  const braced = `'{'${name}'}'`;
  const wrapped =
    (line[start - 1] === '"' || line[start - 1] === "'") && line[end] === line[start - 1];
  return checkedRewrite(
    line,
    meant?.map((argument) => argument.replaceAll(BRACES_STAND_IN, `{${name}}`)) ?? null,
    [
      { start, end, text: braced },
      ...(wrapped ? [{ start: start - 1, end: end + 1, text: braced }] : []),
      { start, end, text: `"${braced}"` },
    ],
  );
}

function bracesAsText(escaped: EscapedValue, line: string): string {
  const { name } = escaped;
  const rewrite = bracesRewrite(line, escaped);
  const how =
    rewrite === null
      ? `quote each brace on its own in single quotes, outside any double quotes, as in '{'${name}'}'`
      : `write ${rewrite.typed} as ${rewrite.rewrite}`;
  return `{${name}} in quotes is still Reviewer's value, so to pass the text {${name}}, ${how}.`;
}

function valueSpelledAsVariable(text: string): CommandValueName | null {
  const name = /^\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?$/u.exec(text)?.[1];
  return COMMAND_VALUES.find((value) => value === name) ?? null;
}

function specialSentence(construct: SpecialConstruct, text: string, line: string): string {
  switch (construct) {
    case "and":
    case "or":
    case "sequence":
      return `${text} runs a second command, and Reviewer runs one program. Put both commands in a script and name the script here.`;
    case "pipe":
      return "| sends one program's output to another, and Reviewer runs one program. Put the pipeline in a script and name the script here.";
    case "background":
      return "& runs a command in the background, which is your shell's job, not Reviewer's. Your command already runs on its own; leave the & out.";
    case "redirect":
      return `${text} redirects input or output, which your shell does and Reviewer doesn't. The output already goes to a log file; for anything else, use a script.`;
    case "subshell":
      return "Parentheses group commands in your shell. To pass them as text, put them in quotes; to group commands, use a script.";
    case "variable": {
      const value = valueSpelledAsVariable(text);
      if (value !== null) {
        return `${text} is a shell variable, and Reviewer reads no shell line. Did you mean {${value}}?`;
      }
      if (!HOME_VARIABLE.test(text)) {
        return `${text} is a shell variable, and Reviewer reads no shell line. Read it in a script, or put the text in single quotes to pass a $ as it is.`;
      }
      const home = homeRewrite(line, text);
      return home === null
        ? `${text} is a shell variable, and Reviewer reads no shell line. For your home folder, write ~/ at the start of an argument, outside any quotes, as in ~/"Application Support". Anywhere else in an argument, write the folder's full path, starting with /.`
        : `${text} is a shell variable, and Reviewer reads no shell line. For your home folder, write ${home.typed} as ${home.rewrite}.`;
    }
    case "substitution":
      return `${text} runs a command and puts in its output, which Reviewer doesn't do. Do that in a script and name the script here.`;
    case "backslash": {
      const sentence =
        "Shells read a backslash differently, so Reviewer takes none, even in quotes. Instead of escaping a space or a quote, put the text in quotes: a \" inside single quotes, a ' inside double quotes. To pass a backslash itself, use a script.";
      const escaped = escapedValueAt(line, construct, text);
      return escaped === null ? sentence : `${sentence} ${bracesAsText(escaped, line)}`;
    }
    case "glob":
      return `${text} matches file names in your shell. To pass it as text, put it in quotes.`;
    case "comment":
      return "# starts a comment at the start of a word, and zsh can read it as part of a file-name pattern elsewhere. To pass it as text, put it in quotes.";
    case "history":
      return "! repeats an earlier command in your shell, even inside double quotes. Put it in single quotes; next to other quoted text it stays in the same argument, as in \"Don't panic\"'!'.";
    case "tilde":
      return "~ is your home folder only at the start of an argument, as ~/ or alone. For a folder in your home anywhere else, write its full path, starting with /; for the character itself, put it in quotes.";
    case "braces": {
      const escaped = escapedValueAt(line, construct, text);
      return escaped === null
        ? "Braces expand into several words in your shell. To pass them as text, put them in quotes."
        : `Braces expand into several words in your shell. To pass them as text, put them in quotes; but ${bracesAsText(escaped, line)}`;
    }
    case "doubledQuote":
      return "Two single quotes in a row are one ' in zsh with rc_quotes set, and nothing in other shells. To pass a ', put it in double quotes, as in \"it's\"; to join two quoted parts, leave out the '' between them.";
    case "control":
      return "The line holds an invisible control character. Type the line again by hand.";
  }
}

function equalsRewrite(word: string, at: EqualsPlace): string | null {
  if (word.includes("'") || word.includes('"')) {
    return null;
  }
  const split = at === "start" ? 0 : word.indexOf("=") + 1;
  const rewrite = `${word.slice(0, split)}"${word.slice(split)}"`;
  return readCommand(`x ${rewrite}`).kind === "accepted" ? rewrite : null;
}

function equalsSentence(word: string, at: EqualsPlace): string {
  const rewrite = equalsRewrite(word, at);
  switch (at) {
    case "start":
      return rewrite === null
        ? 'zsh reads an argument that starts with = as a program to look up, so =ls is /bin/ls. Put the = in quotes, as in "=ls".'
        : `zsh reads an argument that starts with = as a program to look up, so =ls is /bin/ls. Put it in quotes: ${rewrite}.`;
    case "again":
      return rewrite === null
        ? 'An argument can hold one = outside quotes, because some zsh setups read a later one as a program to look up. Put everything after the first = in quotes, as in --set="a=b".'
        : `An argument can hold one = outside quotes, because some zsh setups read a later one as a program to look up. Put everything after the first = in quotes: ${rewrite}.`;
  }
}

type QuotesAdvised = "single" | "double" | "either" | "none";

function quotesAdvised(refusal: CommandRefusal): QuotesAdvised {
  switch (refusal.kind) {
    case "unclosed":
      return refusal.quote === "'" ? "double" : "single";
    case "unknownPlaceholder":
      return "either";
    case "equals":
      return "double";
    case "special":
      return constructQuotes(refusal.construct);
    case "multiline":
    case "tooLong":
    case "assignment":
    case "relativeProgram":
    case "programDash":
    case "valueInProgram":
    case "emptyProgram":
      return "none";
  }
}

function constructQuotes(construct: SpecialConstruct): QuotesAdvised {
  switch (construct) {
    case "variable":
    case "history":
      return "single";
    case "doubledQuote":
      return "double";
    case "subshell":
    case "backslash":
    case "glob":
    case "comment":
    case "tilde":
    case "braces":
      return "either";
    case "and":
    case "or":
    case "pipe":
    case "background":
    case "sequence":
    case "redirect":
    case "substitution":
    case "control":
      return "none";
  }
}

const HOME_ARGUMENT = /(?:^|[ \t])~\//u;
const NOT_IN_DOUBLE = /[$!`]/u;

const MIXED_QUOTES = `A ' can't go inside single quotes, and a $ or ! can't go inside double quotes; quote each part on its own, side by side, as in "It's "'$5'.`;

function neighbourAdvice(quotes: QuotesAdvised, line: string): string {
  if (quotes === "none") {
    return "";
  }
  const home = HOME_ARGUMENT.test(line)
    ? 'Keep a leading ~/ outside the quotes, as in ~/"Library/Application Support".'
    : "";
  const mixed =
    ((quotes === "single" || quotes === "either") && line.includes("'")) ||
    ((quotes === "double" || quotes === "either") && NOT_IN_DOUBLE.test(line))
      ? MIXED_QUOTES
      : "";
  return [home, mixed].filter((sentence) => sentence !== "").join(" ");
}

export function noteSentence(note: CommandNote): string {
  switch (note.kind) {
    case "literalBraces":
      return `{${note.name}} isn't one of Reviewer's values, so it stays as typed.`;
    case "noPrompt":
      return "This line passes neither {prompt} nor {prompt_file}, so your agent gets the prompt only if your program reads REVIEWER_PROMPT_FILE.";
  }
}

export function lineRefusalSentence(why: LineRefusal, line: string): string {
  switch (why.code) {
    case "invalid": {
      const [first] = why.refusals;
      return first === undefined ? "" : refusalSentence(first, line);
    }
    case "unshowable":
      return "The line holds a character the confirmation can't show as itself, such as a control character, or a zero-width space or joiner outside an emoji. Type the line again by hand.";
  }
}

export const STORED_REFUSED_SENTENCE =
  "Reviewer no longer runs this saved command, so Review copies the prompt instead. Change the line and save it again, or remove it.";

export function proposeRefusalSentence(
  refusal: ProposeRefusal | { code: "unexpected" },
  shell: LoginShell,
  line: string,
): string {
  switch (refusal.code) {
    case "cancelled":
      return "Not saved. Change it or save again.";
    case "exposed":
      return `Not saved: commands are off for this run of Reviewer. ${GITHUB_SETTINGS_PLACE} says why.`;
    case "shellUnsupported":
      return unsupportedShellSentence(shell);
    case "invalid":
    case "unshowable":
      return `Not saved. ${lineRefusalSentence(refusal, line)}`;
    case "empty":
      return "Not saved: the line is empty. To stop running a command, press Remove.";
    case "unexpected":
      return "Not saved: Reviewer couldn't ask you to confirm it. Save again.";
  }
}

function unsupportedShellSentence(shell: LoginShell): string {
  return `Reviewer runs commands in zsh, bash, fish or a POSIX shell such as sh or ksh, and your login shell is ${shell.name}. Review copies the prompt.`;
}

export function offSentence(
  off: NonNullable<AgentCommandStatus["off"]>,
  shell: LoginShell,
): string {
  switch (off.kind) {
    case "exposed":
      return `Commands are off for this run of Reviewer, so Review copies the prompt. ${GITHUB_SETTINGS_PLACE} says why.`;
    case "shellUnsupported":
      return unsupportedShellSentence(shell);
  }
}
