import {
  AGENT_COMMAND_MAX,
  readCommand,
  type CommandProblem,
  type CommandValueName,
  type UnfollowedConstruct,
  type WordExpansion,
} from "../../../shared/agent-command";
import type {
  AgentCommandStatus,
  CommandCheck,
  LoginShell,
  ProposeRefusal,
} from "../../../shared/agent-command-ipc";
import { GITHUB_SETTINGS_PLACE } from "./github-failure-message";

// Every sentence the window says about the reader's command, in one place: the values a line can
// name, the problems the shared reading finds in a draft, why main did not keep a line, what the
// login shell said of its program, and what Review does about it on the three surfaces that offer
// it. Pure, so each sentence has a test, and so the Settings row, the queue, Review Pull Request…
// and the overview's callout cannot word one thing two ways.
//
// The words live here, not in `shared/agent-command.ts` beside the names they explain:
// `never-submit.test.ts` reads every string literal under `src/shared/`, and help sentences have no
// business in that scan.
//
// A program's name stands in every sentence as the reader wrote it (`review-in-herdr`), so the
// line under a press names what they will recognise. When the line's start names no program (a
// `$(…)`, a quoted word), the sentences say "your command" instead.

/** Where the command row is, as a sentence names it. */
export const PULL_REQUEST_SETTINGS_PLACE = "Settings ▸ Pull requests";

/** The label of the row, and of the place sentences send the reader to. */
export const COMMAND_LABEL = "Start your agent with a command";

/** The command's program as sentences name it: the line's own, or "your command". */
export type CommandName = { program: string } | { program: null };

/** The name a saved line's program goes by in sentences, read the way main reads it. */
export function commandName(status: AgentCommandStatus): CommandName {
  if (status.command === null) {
    return { program: null };
  }
  return { program: readCommand(status.command, status.shell.family).program };
}

/** What a press would run, as the window knows it before the press: the program's name, and
 * whether the login shell's last answer was that it can't find it. That answer is main's latest
 * check (after each confirmed save, and each time Settings opens), never one asked for the press:
 * the window says what it already knows and leaves the run to find out. */
export type RunTarget = { name: CommandName; missing: boolean };

/** The saved line's run target under `status`. */
export function runTarget(status: AgentCommandStatus): RunTarget {
  return { name: commandName(status), missing: status.check.kind === "notFound" };
}

/** The program's name in the middle of a sentence. */
export function named(name: CommandName): string {
  return name.program ?? "your command";
}

/** The program's name at the start of a sentence: "your command" is capitalised, a program's own
 * name never is, because `review-in-herdr` is what the reader typed. */
export function namedFirst(name: CommandName): string {
  return name.program ?? "Your command";
}

/** One value's line in All values: what it is, for a reader who has never seen it. */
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
  }
}

/** What the shared reading found in a draft, in the reader's words. */
export function problemSentence(problem: CommandProblem): string {
  switch (problem.kind) {
    case "multiline":
      return "One line only. Put a longer script in a file and run that.";
    case "tooLong":
      return `${AGENT_COMMAND_MAX} characters at most.`;
    case "unclosed":
      return `A ${problem.opener} is opened and never closed.`;
    case "unfollowed":
      return `Reviewer can't tell how your shell reads {${problem.name}} after ${constructPhrase(problem.construct)}, so it won't put the value there. Move that part into a script and pass {${problem.name}} to the script as an argument.`;
    case "sharesWord":
      return sharesWordSentence(problem.expansion, problem.name);
    case "unknownPlaceholder":
      return `{${problem.name}} isn't one of Reviewer's values, so it stays as typed.`;
    case "shellVariable":
      return `\${${problem.name}} is your shell's own variable, which Reviewer doesn't set. Did you mean {${problem.name}}?`;
    case "noPrompt":
      return "This line doesn't use the prompt, so your agent won't get it.";
    case "fishSingleQuoteBackslash":
      return "fish reads a backslash inside single quotes differently from what the preview shows. Use double quotes.";
  }
}

/** Where the reading stopped following the line, as the middle of a sentence names it. */
function constructPhrase(construct: UnfollowedConstruct): string {
  switch (construct) {
    case "case":
      return "a case inside $(…)";
    case "comment":
      return "a # inside $(…) or backticks";
    case "arithmetic":
      return "arithmetic such as $((…)), ((…)) or $[…]";
    case "parameter":
      return "a ${…} that holds more than a name";
    case "hereDocument":
      return "a here-document (<<)";
    case "hereString":
      return "<<<, which your shell may not read";
    case "ansiC":
      return "$'…', which your shell may not read";
    case "backtickEscape":
      return 'a backslash before \\, `, $ or " inside backticks';
    case "nestedBacktick":
      return "a backtick inside quotes or $(…) inside backticks";
    case "fishSingleQuoteEscape":
      return "a backslash inside single quotes, which fish reads as an escape";
  }
}

/** A value in a word that an expansion reads whole: what the shell does, and how to keep them
 * apart. */
function sharesWordSentence(expansion: WordExpansion, name: CommandValueName): string {
  switch (expansion) {
    case "tilde":
      return `Your shell can read {${name}} after ~ as a user's name. Put a / right after the ~, or put {${name}} in a word of its own.`;
    case "equals":
      return `zsh reads a word that starts with = as a program to look up, {${name}} included. Quote the =, or put {${name}} in a word of its own.`;
    case "braces":
      return `Your shell can expand the braces in this word together with {${name}}. Quote the braces, or put {${name}} in a word of its own.`;
  }
}

/** Why main did not keep a proposed line, said under the field. `unexpected` is an IPC call
 * that rejected instead of answering. */
export function proposeRefusalSentence(
  refusal: ProposeRefusal | { code: "unexpected" },
  shell: LoginShell,
): string {
  switch (refusal.code) {
    case "cancelled":
      return "Not saved. Change it or save again.";
    case "exposed":
      return `Not saved: commands are off for this run of Reviewer. ${GITHUB_SETTINGS_PLACE} says why.`;
    case "shellUnsupported":
      return unsupportedShellSentence(shell);
    case "invalid": {
      const first = refusal.problems[0];
      return first === undefined ? "Not saved." : `Not saved. ${problemSentence(first)}`;
    }
    case "empty":
      return "Not saved: the line is empty. To stop running a command, press Remove.";
    case "unshowable":
      return "Not saved: the line holds a character the confirmation can't show, such as a control character. Type the line again by hand.";
    case "unexpected":
      return "Not saved: Reviewer couldn't ask you to confirm it. Save again.";
  }
}

function unsupportedShellSentence(shell: LoginShell): string {
  return `Reviewer runs commands in zsh, bash, fish or a POSIX shell such as sh or ksh, and your login shell is ${shell.name}. Review copies the prompt.`;
}

/** How the row draws what the login shell said: `found` with a check mark, `missing` as a warning
 * (the one answer the reader must act on, or Review's run of the line fails), `plain` as a muted
 * note. */
export type CheckTone = "found" | "missing" | "plain";

/** What the row says once a line is saved: what the login shell said of its program, how it is
 * drawn, and whether Check again is offered. `checking` is a check out now. */
export type CheckLine = { sentence: string; tone: CheckTone; checkAgain: boolean };

export function checkLine(
  check: CommandCheck | { kind: "checking" },
  name: CommandName,
): CheckLine {
  switch (check.kind) {
    case "checking":
      return {
        sentence:
          name.program === null
            ? "Saved."
            : `Saved. Checking that your shell finds ${name.program}…`,
        tone: "plain",
        checkAgain: false,
      };
    case "found":
      return {
        sentence: `Saved. Your shell finds ${check.program}.`,
        tone: "found",
        checkAgain: true,
      };
    case "notFound":
      return {
        sentence: `Your shell couldn't find ${check.program} when Reviewer last checked. Review still runs the line, which fails while ${check.program} is missing. Check the name, and that it is on the PATH your terminal uses.`,
        tone: "missing",
        checkAgain: true,
      };
    case "noProgram":
      return {
        sentence:
          "Saved. Reviewer can't tell which program this line starts, so it didn't check it.",
        tone: "plain",
        checkAgain: false,
      };
    case "noAnswer":
      return {
        sentence: "Your login shell didn't answer in time when Reviewer asked it.",
        tone: "plain",
        checkAgain: true,
      };
    case "notChecked":
      return { sentence: "Saved.", tone: "plain", checkAgain: true };
  }
}

/** Why this run of the app will not run the saved line, as the row says it. */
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

/** The faint line under the queue's heading while a line is saved, and whether it is a warning:
 * what Review and Re-review do, that the login shell could not find the program when last asked,
 * or why they copy the prompt this time. Null with no line saved. */
export type QueueCommandLine = { sentence: string; warning: boolean };

export function queueCommandLine(status: AgentCommandStatus | null): QueueCommandLine | null {
  if (status === null || status.command === null) {
    return null;
  }
  if (status.off === null) {
    const target = runTarget(status);
    return target.missing
      ? {
          sentence: `Review and Re-review run ${named(target.name)}, but your shell couldn't find it when Reviewer last checked.`,
          warning: true,
        }
      : { sentence: `Review and Re-review run ${named(target.name)}.`, warning: false };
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

/** The sentence a press's tooltip or line ends with when the login shell last said it can't find
 * the program, so what the press promises and what Settings says agree. Empty otherwise. */
function missingNote(target: RunTarget): string {
  return target.missing
    ? ` Your shell couldn't find ${named(target.name)} when Reviewer last checked.`
    : "";
}

/** A queue row's tooltip for a press that runs the command. */
export function queueRunHint(kind: "review" | "reReview", target: RunTarget): string {
  switch (kind) {
    case "review":
      return `Fetches the pull request into its worktree, then runs ${named(target.name)}.${missingNote(target)}`;
    case "reReview":
      return `Fetches the new commits into the pull request's worktree, then runs ${named(target.name)} with a prompt to review what changed since your review.${missingNote(target)}`;
  }
}

/** The line under Review Pull Request…'s fetch button while a press would run the command. */
export function dialogRunLine(target: RunTarget): string {
  return `Then Reviewer runs ${named(target.name)}.${missingNote(target)}`;
}

/** The overview callout's tooltip on Re-review while it runs the command. */
export function calloutRunHint(target: RunTarget): string {
  return `Runs ${named(target.name)} with a prompt asking your agent to review what changed since this review.${missingNote(target)}`;
}

/** A button's tooltip while its pull request's last run has not ended. */
export function stillRunningHint(name: CommandName): string {
  return `${namedFirst(name)} from your last press is still running.`;
}
