import {
  AGENT_COMMAND_MAX,
  argvOf,
  COMMAND_VALUES,
  readCommand,
  refusedAt,
  type CommandNote,
  type CommandRefusal,
  type CommandValueName,
  type EqualsPlace,
  type SpecialConstruct,
} from "../../../shared/agent-command";
import type {
  AgentCommandStatus,
  CommandCheck,
  LineRefusal,
  LoginShell,
  PassedOver,
  ProposeRefusal,
  ShellMeaning,
  UnsafePathEntry,
} from "../../../shared/agent-command-ipc";
import { GITHUB_SETTINGS_PLACE } from "./github-failure-message";
import { shortPath } from "./short-path";

export const PULL_REQUEST_SETTINGS_PLACE = "Settings ▸ GitHub";

export const COMMAND_LABEL = "Start your agent with a command";

export type CommandName = { program: string } | { program: null };

export function commandName(status: AgentCommandStatus): CommandName {
  const reading = status.command === null ? null : readCommand(status.command);
  return { program: reading?.kind === "accepted" ? reading.program : null };
}

export type RunTrouble = "notFound" | "unsafePath";
export type RunTarget = { name: CommandName; trouble: RunTrouble | null };

export function runTarget(status: AgentCommandStatus): RunTarget {
  return { name: commandName(status), trouble: troubleOf(status.check) };
}

function troubleOf(check: CommandCheck): RunTrouble | null {
  switch (check.kind) {
    case "notFound":
    case "unsafePath":
      return check.kind;
    case "found":
    case "noAnswer":
    case "notChecked":
      return null;
  }
}

export function named(name: CommandName): string {
  return name.program ?? "your command";
}

export function namedFirst(name: CommandName): string {
  return name.program ?? "Your command";
}

export function valueMeaning(name: CommandValueName): string {
  switch (name) {
    case "worktree":
      return "The folder the pull request is checked out in. Your command also starts there.";
    case "prompt_file":
      return "A file holding the prompt, written just before your command runs.";
    case "prompt":
      return "The prompt itself, the words Review would otherwise copy for you to paste.";
    case "title":
      return "The pull request's title.";
    case "label":
      return "A short name, like api-91: lower-case letters, digits and hyphens. Safe as a herdr agent name or a tmux window name.";
    case "pr":
      return "The pull request's address on GitHub.";
    case "base":
      return "The branch it merges into, as GitHub names it.";
    case "head":
      return "The commit the worktree is on.";
    case "since":
      return "For a re-review, the commit your last review read. Empty for a first review.";
    case "history":
      return "A file with your earlier reviews of the pull request and its conversation on GitHub. Empty when it couldn't be written.";
    case "author":
      return "The author's GitHub login. Empty when GitHub names none.";
    case "kind":
      return "review or re-review.";
    case "focus":
      return "What you asked this review to look hardest at, typed beside Review. Empty when you asked nothing in particular.";
  }
}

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
    const texts =
      rest === "" ? ["~"] : rest.startsWith("/") ? [`~${rest}`, `~/"${rest.slice(1)}"`] : [];
    return texts.map((text) => ({ start, end, text }));
  });
  return checkedRewrite(line, meant, tries);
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

export type CheckTone = "found" | "missing" | "plain";

export type CheckLine = { sentence: string; tone: CheckTone; checkAgain: boolean };

const FOUND_PATH_SHOWN = 60;

function entryGroup(entries: readonly string[], one: string, many: string): string | null {
  const words = [...new Set(entries)].map((entry) =>
    entry === "" ? "an empty entry" : `"${entry}"`,
  );
  if (words.length === 0) {
    return null;
  }
  const listed =
    words.length === 1
      ? (words[0] ?? "")
      : `${words.slice(0, -1).join(", ")} and ${words.at(-1) ?? ""}`;
  return `${listed}, ${words.length === 1 ? one : many}`;
}

export function unsafeEntriesPhrase(entries: readonly UnsafePathEntry[]): string {
  const of = (why: UnsafePathEntry["why"]): string[] =>
    entries.filter((each) => each.why === why).map((each) => each.entry);
  return [
    entryGroup(of("notFull"), "a folder that isn't a full path", "folders that aren't full paths"),
    entryGroup(
      of("inWorktree"),
      "a folder inside the pull request's worktree",
      "folders inside the pull request's worktree",
    ),
  ]
    .filter((group) => group !== null)
    .join(", and ");
}

function terminalRunsInstead(program: string, meaning: ShellMeaning): string {
  switch (meaning) {
    case "alias":
      return `Your shell also has an alias named ${program}, which a terminal would run instead; Review never runs an alias. To run what the alias does, put it in a script and name the script here.`;
    case "shell":
      return `Your shell also has its own ${program}, a function or a command built into it, which a terminal would run instead; Review never runs it. To run that, put it in a script and name the script here.`;
  }
}

function passedOverWords(passedOver: PassedOver): { what: string; fix: string } {
  const path = shortPath(passedOver.path, FOUND_PATH_SHOWN);
  switch (passedOver.why) {
    case "folder":
      return { what: `${path} is a folder, not a program`, fix: "Check the name." };
    case "notExecutable":
      return { what: `${path} isn't executable`, fix: "Make it executable with chmod +x." };
    case "interpreterMissing":
      return {
        what: `${path} is a script whose #! line names a program that isn't there`,
        fix: "Fix its first line.",
      };
    case "interpreterUnusable":
      return {
        what: `${path} is a script whose #! line names something that can't be run`,
        fix: "Fix its first line.",
      };
  }
}

function notFoundSentence(check: Extract<CommandCheck, { kind: "notFound" }>): string {
  const { program, shellMeaning, passedOver } = check;
  const byPath = !check.searched;
  if (passedOver !== null) {
    const { what, fix } = passedOverWords(passedOver);
    const alone = byPath
      ? `${what}, so Review's run would fail. ${fix}`
      : `${what}, and no other folder on your PATH holds a program named ${program}, so Review's run would fail. ${fix}`;
    return shellMeaning === null ? alone : `${alone} ${shellAlsoSentence(program, shellMeaning)}`;
  }
  if (byPath) {
    return `There's no file at ${program}, so Review's run would fail. Check the path.`;
  }
  switch (shellMeaning) {
    case "alias":
      return `${program} is an alias in your shell, and no folder on your PATH holds a program of that name. Review starts only programs, never an alias, so its run would fail. Put what the alias does in a script and name the script here.`;
    case "shell":
      return `${program} is part of your shell, a function or a command built into it, and no folder on your PATH holds a program of that name. Review starts only programs, so its run would fail. Put what it does in a script and name the script here.`;
    case null:
      return `No folder on your PATH holds a program named ${program}, so Review's run would fail. Check the name, and that it is on the PATH your terminal uses.`;
  }
}

function shellAlsoSentence(program: string, meaning: ShellMeaning): string {
  switch (meaning) {
    case "alias":
      return `${program} is also an alias in your shell, which Review never runs.`;
    case "shell":
      return `${program} is also part of your shell, which Review never runs.`;
  }
}

export function checkLine(
  check: CommandCheck | { kind: "checking" },
  name: CommandName,
): CheckLine {
  switch (check.kind) {
    case "checking":
      return {
        sentence:
          name.program === null ? "Saved." : `Saved. Checking which file ${name.program} is…`,
        tone: "plain",
        checkAgain: false,
      };
    case "found": {
      const start = `Saved. Review will start ${shortPath(check.path, FOUND_PATH_SHOWN)}.`;
      return {
        sentence:
          check.shellMeaning === null
            ? start
            : `${start} ${terminalRunsInstead(check.program, check.shellMeaning)}`,
        tone: "found",
        checkAgain: true,
      };
    }
    case "notFound":
      return { sentence: notFoundSentence(check), tone: "missing", checkAgain: true };
    case "unsafePath":
      return {
        sentence: `Your PATH holds ${unsafeEntriesPhrase(check.entries)}. Your command starts in the pull request's folder, where that would find the author's files, so Review copies the prompt instead of running it. Take it out of your PATH in your shell's startup files.`,
        tone: "missing",
        checkAgain: true,
      };
    case "noAnswer":
      return {
        sentence: "Your login shell didn't answer in time when Reviewer asked it for its PATH.",
        tone: "plain",
        checkAgain: true,
      };
    case "notChecked":
      return { sentence: "Saved.", tone: "plain", checkAgain: true };
  }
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

export type QueueCommandLine = { sentence: string; warning: boolean };

export function queueCommandLine(status: AgentCommandStatus | null): QueueCommandLine | null {
  if (status === null) {
    return null;
  }
  if (status.refused !== null) {
    return {
      sentence: "Review copies the prompt: Reviewer no longer runs your saved command.",
      warning: true,
    };
  }
  if (status.command === null) {
    return null;
  }
  if (status.off === null) {
    const target = runTarget(status);
    return target.trouble === null
      ? { sentence: `Review and Re-review run ${named(target.name)}.`, warning: false }
      : {
          sentence: `Review and Re-review run ${named(target.name)},${troubleClause(target)}`,
          warning: true,
        };
  }
  switch (status.off.kind) {
    case "exposed":
      return {
        sentence: "Commands are off for this run of Reviewer, so Review copies the prompt.",
        warning: false,
      };
    case "shellUnsupported":
      return {
        sentence: `Reviewer can't run commands in ${status.shell.name}, so Review copies the prompt.`,
        warning: false,
      };
  }
}

function troubleClause(target: RunTarget): string {
  switch (target.trouble) {
    case "notFound":
      return " but when Reviewer last checked, there was no program of that name to start.";
    case "unsafePath":
      return " but not while your PATH holds a folder that isn't a full path: they copy the prompt instead.";
    case null:
      return ".";
  }
}

function missingNote(target: RunTarget): string {
  switch (target.trouble) {
    case "notFound":
      return ` When Reviewer last checked, there was no program named ${named(target.name)} to start.`;
    case "unsafePath":
      return " While your PATH holds a folder that isn't a full path, Review copies the prompt instead.";
    case null:
      return "";
  }
}

export function queueRunHint(kind: "review" | "reReview", target: RunTarget): string {
  switch (kind) {
    case "review":
      return `Fetches the pull request into its worktree, then runs ${named(target.name)}.${missingNote(target)}`;
    case "reReview":
      return `Fetches the new commits into the pull request's worktree, then runs ${named(target.name)} with a prompt to review what changed since your review.${missingNote(target)}`;
  }
}

export function dialogRunLine(target: RunTarget): string {
  return `Then Reviewer runs ${named(target.name)}.${missingNote(target)}`;
}

export function calloutRunHint(target: RunTarget): string {
  return `Runs ${named(target.name)} with a prompt asking your agent to review what changed since this review.${missingNote(target)}`;
}

export function stillRunningHint(name: CommandName): string {
  return `${namedFirst(name)} from your last press is still running.`;
}
