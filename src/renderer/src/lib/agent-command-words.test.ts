import { describe, expect, it } from "vitest";
import { COMMAND_VALUES } from "../../../shared/agent-command";
import type { AgentCommandStatus } from "../../../shared/agent-command-ipc";
import {
  checkLine,
  commandName,
  offSentence,
  problemSentence,
  proposeRefusalSentence,
  queueCommandLine,
  queueRunHint,
  stillRunningHint,
  valueMeaning,
} from "./agent-command-words";

// The command's sentences: each problem, each refusal of a save, each answer of the login shell,
// and what the queue says before a press.

const ZSH = { name: "zsh", family: "zsh" } as const;
const SAVED: AgentCommandStatus = {
  command: "review-in-herdr {worktree} {prompt_file} {title}",
  check: { kind: "notChecked" },
  shell: ZSH,
  off: null,
};
const HERDR = { program: "review-in-herdr" } as const;

describe("problemSentence", () => {
  it("words every problem the reading can find", () => {
    expect(problemSentence({ kind: "multiline" })).toBe(
      "One line only. Put a longer script in a file and run that.",
    );
    expect(problemSentence({ kind: "tooLong" })).toBe("2000 characters at most.");
    expect(problemSentence({ kind: "unclosed", opener: "$(" })).toBe(
      "A $( is opened and never closed.",
    );
    expect(problemSentence({ kind: "unknownPlaceholder", name: "worktre" })).toBe(
      "{worktre} isn't one of Reviewer's values, so it stays as typed.",
    );
    expect(problemSentence({ kind: "shellVariable", name: "worktree" })).toBe(
      "${worktree} is your shell's own variable, which Reviewer doesn't set. Did you mean {worktree}?",
    );
    expect(problemSentence({ kind: "noPrompt" })).toBe(
      "This line doesn't use the prompt, so your agent won't get it.",
    );
    expect(problemSentence({ kind: "fishSingleQuoteBackslash" })).toBe(
      "fish reads a backslash inside single quotes differently from what the preview shows. Use double quotes.",
    );
  });
});

describe("proposeRefusalSentence", () => {
  it("words every refusal of a save", () => {
    expect(proposeRefusalSentence({ code: "cancelled" }, ZSH)).toBe(
      "Not saved. Change it or save again.",
    );
    expect(proposeRefusalSentence({ code: "exposed" }, ZSH)).toBe(
      "Not saved: commands are off for this run of Reviewer. Settings ▸ GitHub says why.",
    );
    expect(
      proposeRefusalSentence({ code: "shellUnsupported" }, { name: "tcsh", family: "unsupported" }),
    ).toBe(
      "Reviewer runs commands in zsh, bash or fish, and your login shell is tcsh. Review copies the prompt.",
    );
    expect(
      proposeRefusalSentence({ code: "invalid", problems: [{ kind: "multiline" }] }, ZSH),
    ).toBe("Not saved. One line only. Put a longer script in a file and run that.");
    expect(proposeRefusalSentence({ code: "empty" }, ZSH)).toBe(
      "Not saved: the line is empty. To stop running a command, press Remove.",
    );
    expect(proposeRefusalSentence({ code: "unshowable" }, ZSH)).toBe(
      "Not saved: the line holds a character the confirmation can't show, such as a control character. Type the line again by hand.",
    );
    expect(proposeRefusalSentence({ code: "unexpected" }, ZSH)).toBe(
      "Not saved: Reviewer couldn't ask you to confirm it. Save again.",
    );
  });
});

describe("checkLine", () => {
  it("says the shell is being asked, then what it said", () => {
    expect(checkLine({ kind: "checking" }, HERDR)).toEqual({
      sentence: "Saved. Checking that your shell finds review-in-herdr…",
      found: false,
      checkAgain: false,
    });
    expect(checkLine({ kind: "found", program: "review-in-herdr" }, HERDR)).toEqual({
      sentence: "Saved. Your shell finds review-in-herdr.",
      found: true,
      checkAgain: true,
    });
    expect(checkLine({ kind: "notFound", program: "review-in-herdr" }, HERDR)).toEqual({
      sentence:
        "Your shell can't find review-in-herdr. Check it is installed and on the PATH your terminal uses, then check again.",
      found: false,
      checkAgain: true,
    });
    expect(checkLine({ kind: "noProgram" }, { program: null })).toEqual({
      sentence: "Saved. Reviewer can't tell which program this line starts, so it didn't check it.",
      found: false,
      checkAgain: false,
    });
    expect(checkLine({ kind: "noAnswer" }, HERDR)).toEqual({
      sentence: "Your login shell didn't answer in time when Reviewer asked it.",
      found: false,
      checkAgain: true,
    });
    expect(checkLine({ kind: "notChecked" }, HERDR)).toEqual({
      sentence: "Saved.",
      found: false,
      checkAgain: true,
    });
  });
});

describe("the queue's words", () => {
  it("names the program the saved line starts, or says 'your command'", () => {
    expect(commandName(SAVED)).toEqual(HERDR);
    expect(commandName({ ...SAVED, command: '"$(which x)" {prompt}' })).toEqual({ program: null });
    expect(queueCommandLine(SAVED)).toBe("Review and Re-review run review-in-herdr.");
    expect(queueCommandLine({ ...SAVED, command: '"$(which x)" {prompt}' })).toBe(
      "Review and Re-review run your command.",
    );
  });

  it("says nothing with no line saved, and why Review copies on a run that will not run it", () => {
    expect(queueCommandLine(null)).toBeNull();
    expect(queueCommandLine({ ...SAVED, command: null })).toBeNull();
    expect(queueCommandLine({ ...SAVED, off: { kind: "exposed" } })).toBe(
      "Commands are off for this run of Reviewer, so Review copies the prompt.",
    );
    expect(
      queueCommandLine({
        ...SAVED,
        shell: { name: "tcsh", family: "unsupported" },
        off: { kind: "shellUnsupported" },
      }),
    ).toBe("Reviewer can't run commands in tcsh, so Review copies the prompt.");
  });

  it("says what a press does in the row's tooltip", () => {
    expect(queueRunHint("review", HERDR)).toBe(
      "Fetches the pull request into its worktree, then runs review-in-herdr.",
    );
    expect(queueRunHint("reReview", HERDR)).toBe(
      "Fetches the new commits into the pull request's worktree, then runs review-in-herdr with a prompt to review what changed since your review.",
    );
    expect(stillRunningHint({ program: null })).toBe(
      "Your command from your last press is still running.",
    );
  });

  it("words why this run will not run a command, in the row", () => {
    expect(offSentence({ kind: "exposed" }, ZSH)).toBe(
      "Commands are off for this run of Reviewer, so Review copies the prompt. Settings ▸ GitHub says why.",
    );
  });
});

describe("valueMeaning", () => {
  it("explains every value a line can name", () => {
    for (const name of COMMAND_VALUES) {
      expect(valueMeaning(name).length, name).toBeGreaterThan(10);
    }
  });
});
