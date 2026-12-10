import { describe, expect, it } from "vitest";
import { COMMAND_VALUES, UNFOLLOWED_CONSTRUCTS } from "../../../shared/agent-command";
import type { AgentCommandStatus } from "../../../shared/agent-command-ipc";
import {
  calloutRunHint,
  checkLine,
  commandName,
  dialogRunLine,
  offSentence,
  problemSentence,
  proposeRefusalSentence,
  queueCommandLine,
  queueRunHint,
  runTarget,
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
const MISSING: AgentCommandStatus = {
  ...SAVED,
  check: { kind: "notFound", program: "review-in-herdr" },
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

  it("says where the reading stopped following the line, and what to do instead", () => {
    expect(problemSentence({ kind: "unfollowed", construct: "case", name: "title" })).toBe(
      "Reviewer can't tell how your shell reads {title} after a case inside $(…), so it won't put the value there. Move that part into a script and pass {title} to the script as an argument.",
    );
    const phrases = UNFOLLOWED_CONSTRUCTS.map((construct) =>
      problemSentence({ kind: "unfollowed", construct, name: "base" }),
    );
    expect(phrases).toEqual([
      expect.stringContaining("{base} after a case inside $(…), so"),
      expect.stringContaining("{base} after a # inside $(…) or backticks, so"),
      expect.stringContaining("{base} after arithmetic such as $((…)), ((…)) or $[…], so"),
      expect.stringContaining("{base} after a ${…} that holds more than a name, so"),
      expect.stringContaining("{base} after a here-document (<<), so"),
      expect.stringContaining("{base} after <<<, which your shell may not read, so"),
      expect.stringContaining("{base} after $'…', which your shell may not read, so"),
      expect.stringContaining('{base} after a backslash before \\, `, $ or " inside backticks, so'),
      expect.stringContaining("{base} after a backtick inside quotes or $(…) inside backticks, so"),
      expect.stringContaining(
        "{base} after a backslash inside single quotes, which fish reads as an escape, so",
      ),
    ]);
  });

  it("says which expansion would read a value with its word, and how to keep them apart", () => {
    expect(problemSentence({ kind: "sharesWord", expansion: "tilde", name: "title" })).toBe(
      "Your shell can read {title} after ~ as a user's name. Put a / right after the ~, or put {title} in a word of its own.",
    );
    expect(problemSentence({ kind: "sharesWord", expansion: "equals", name: "title" })).toBe(
      "zsh reads a word that starts with = as a program to look up, {title} included. Quote the =, or put {title} in a word of its own.",
    );
    expect(problemSentence({ kind: "sharesWord", expansion: "braces", name: "title" })).toBe(
      "Your shell can expand the braces in this word together with {title}. Quote the braces, or put {title} in a word of its own.",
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
      "Reviewer runs commands in zsh, bash, fish or a POSIX shell such as sh or ksh, and your login shell is tcsh. Review copies the prompt.",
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
      tone: "plain",
      checkAgain: false,
    });
    expect(checkLine({ kind: "found", program: "review-in-herdr" }, HERDR)).toEqual({
      sentence: "Saved. Your shell finds review-in-herdr.",
      tone: "found",
      checkAgain: true,
    });
    expect(checkLine({ kind: "notFound", program: "review-in-herdr" }, HERDR)).toEqual({
      sentence:
        "Your shell couldn't find review-in-herdr when Reviewer last checked. Review still runs the line, which fails while review-in-herdr is missing. Check the name, and that it is on the PATH your terminal uses.",
      tone: "missing",
      checkAgain: true,
    });
    expect(checkLine({ kind: "noProgram" }, { program: null })).toEqual({
      sentence: "Saved. Reviewer can't tell which program this line starts, so it didn't check it.",
      tone: "plain",
      checkAgain: false,
    });
    expect(checkLine({ kind: "noAnswer" }, HERDR)).toEqual({
      sentence: "Your login shell didn't answer in time when Reviewer asked it.",
      tone: "plain",
      checkAgain: true,
    });
    expect(checkLine({ kind: "notChecked" }, HERDR)).toEqual({
      sentence: "Saved.",
      tone: "plain",
      checkAgain: true,
    });
  });
});

describe("the queue's words", () => {
  it("names the program the saved line starts, or says 'your command'", () => {
    expect(commandName(SAVED)).toEqual(HERDR);
    expect(commandName({ ...SAVED, command: '"$(which x)" {prompt}' })).toEqual({ program: null });
    expect(queueCommandLine(SAVED)).toEqual({
      sentence: "Review and Re-review run review-in-herdr.",
      warning: false,
    });
    expect(queueCommandLine({ ...SAVED, command: '"$(which x)" {prompt}' })).toEqual({
      sentence: "Review and Re-review run your command.",
      warning: false,
    });
    expect(
      queueCommandLine({ ...SAVED, check: { kind: "found", program: "review-in-herdr" } }),
    ).toEqual({ sentence: "Review and Re-review run review-in-herdr.", warning: false });
  });

  it("warns when the login shell last said it can't find the program", () => {
    expect(queueCommandLine(MISSING)).toEqual({
      sentence:
        "Review and Re-review run review-in-herdr, but your shell couldn't find it when Reviewer last checked.",
      warning: true,
    });
  });

  it("stays as it is while no check has answered, or the shell did not answer", () => {
    for (const check of [{ kind: "notChecked" }, { kind: "noAnswer" }] as const) {
      expect(queueCommandLine({ ...SAVED, check })).toEqual({
        sentence: "Review and Re-review run review-in-herdr.",
        warning: false,
      });
    }
  });

  it("says nothing with no line saved, and why Review copies on a run that will not run it", () => {
    expect(queueCommandLine(null)).toBeNull();
    expect(queueCommandLine({ ...SAVED, command: null })).toBeNull();
    expect(queueCommandLine({ ...SAVED, off: { kind: "exposed" } })).toEqual({
      sentence: "Commands are off for this run of Reviewer, so Review copies the prompt.",
      warning: false,
    });
    expect(
      queueCommandLine({
        ...SAVED,
        shell: { name: "tcsh", family: "unsupported" },
        off: { kind: "shellUnsupported" },
      }),
    ).toEqual({
      sentence: "Reviewer can't run commands in tcsh, so Review copies the prompt.",
      warning: false,
    });
  });

  it("says what a press does in the row's tooltip", () => {
    expect(queueRunHint("review", runTarget(SAVED))).toBe(
      "Fetches the pull request into its worktree, then runs review-in-herdr.",
    );
    expect(queueRunHint("reReview", runTarget(SAVED))).toBe(
      "Fetches the new commits into the pull request's worktree, then runs review-in-herdr with a prompt to review what changed since your review.",
    );
    expect(stillRunningHint({ program: null })).toBe(
      "Your command from your last press is still running.",
    );
  });

  it("ends every press's words with the shell's last answer when it can't find the program", () => {
    const missing = runTarget(MISSING);
    const note = " Your shell couldn't find review-in-herdr when Reviewer last checked.";
    expect(missing).toEqual({ name: HERDR, missing: true });
    expect(queueRunHint("review", missing)).toBe(
      `Fetches the pull request into its worktree, then runs review-in-herdr.${note}`,
    );
    expect(queueRunHint("reReview", missing)).toBe(
      `Fetches the new commits into the pull request's worktree, then runs review-in-herdr with a prompt to review what changed since your review.${note}`,
    );
    expect(dialogRunLine(missing)).toBe(`Then Reviewer runs review-in-herdr.${note}`);
    expect(calloutRunHint(missing)).toBe(
      `Runs review-in-herdr with a prompt asking your agent to review what changed since this review.${note}`,
    );
    expect(dialogRunLine(runTarget(SAVED))).toBe("Then Reviewer runs review-in-herdr.");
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
