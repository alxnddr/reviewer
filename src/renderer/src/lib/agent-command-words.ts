import type { CommandValueName } from "../../../shared/agent-command";
import { readCommand } from "../../../shared/agent-command-read";
import type {
  AgentCommandStatus,
  CommandCheck,
  PassedOver,
  ShellMeaning,
  UnsafePathEntry,
} from "../../../shared/agent-command-ipc";
import { shortPath } from "./short-path";

export const COMMAND_LABEL = "Start your agent with a command";

export type CommandName = { program: string } | { program: null };

export function commandName(status: AgentCommandStatus): CommandName {
  const reading = status.command === null ? null : readCommand(status.command);
  return { program: reading?.kind === "accepted" ? reading.program : null };
}

type RunTrouble = "notFound" | "unsafePath";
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

type CheckTone = "found" | "missing" | "plain";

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

type QueueCommandLine = { sentence: string; warning: boolean };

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
