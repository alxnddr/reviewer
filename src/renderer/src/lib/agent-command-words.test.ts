import { describe, expect, it } from "vitest";
import {
  argvOf,
  COMMAND_VALUES,
  readCommand,
  SPECIAL_CONSTRUCTS,
  type CommandValueName,
  type SpecialConstruct,
} from "../../../shared/agent-command";
import type { AgentCommandStatus } from "../../../shared/agent-command-ipc";
import {
  calloutRunHint,
  checkLine,
  commandName,
  dialogRunLine,
  lineRefusalSentence,
  noteSentence,
  offSentence,
  proposeRefusalSentence,
  refusalSentence,
  STORED_REFUSED_SENTENCE,
  queueCommandLine,
  queueRunHint,
  runTarget,
  stillRunningHint,
  valueMeaning,
} from "./agent-command-words";

// The command's sentences: each refusal and note of the reading, each refusal of a save, each
// answer of the login shell, and what the queue says before a press.

const ZSH = { name: "zsh", family: "zsh" } as const;
const SAVED: AgentCommandStatus = {
  command: "review-in-herdr {worktree} {prompt_file} {title}",
  refused: null,
  check: { kind: "notChecked" },
  shell: ZSH,
  off: null,
};
const MISSING: AgentCommandStatus = {
  ...SAVED,
  check: { kind: "notFound", program: "review-in-herdr" },
};
const HERDR = { program: "review-in-herdr" } as const;

describe("refusalSentence", () => {
  it("gives the commonest constructs words of their own, each with the way out", () => {
    const special = (construct: SpecialConstruct, text: string): string =>
      refusalSentence({ kind: "special", construct, text });
    expect(special("and", "&&")).toBe(
      "&& runs a second command, and Reviewer runs one program. Put both commands in a script and name the script here.",
    );
    expect(special("pipe", "|")).toBe(
      "| sends one program's output to another, and Reviewer runs one program. Put the pipeline in a script and name the script here.",
    );
    expect(special("redirect", ">")).toBe(
      "> redirects input or output, which your shell does and Reviewer doesn't. The output already goes to a log file; for anything else, use a script.",
    );
    expect(special("variable", "$HOME")).toBe(
      "$HOME is a shell variable, and Reviewer reads no shell line. For your home folder, start the argument with ~/ instead.",
    );
    expect(special("variable", "$EDITOR")).toBe(
      "$EDITOR is a shell variable, and Reviewer reads no shell line. Read it in a script, or put the text in single quotes to pass a $ as it is.",
    );
    expect(special("variable", "${title}")).toBe(
      "${title} is a shell variable, and Reviewer reads no shell line. Did you mean {title}?",
    );
    expect(special("backslash", "\\")).toBe(
      `Shells read a backslash differently, so Reviewer takes none, even in quotes. Instead of escaping a space or a quote, put the text in quotes: a " inside single quotes, a ' inside double quotes. To pass a backslash itself, use a script.`,
    );
    expect(special("braces", "{")).toBe(
      "Braces expand into several words in your shell. To pass them as text, put them in quotes.",
    );
    expect(refusalSentence({ kind: "assignment", text: "A=b" })).toBe(
      "A=b sets a variable in a shell, and Reviewer reads no shell line. To set one for your program, start with env: env A=b your-program …",
    );
  });

  it("words every construct, naming what the reader typed", () => {
    for (const construct of SPECIAL_CONSTRUCTS) {
      const sentence = refusalSentence({ kind: "special", construct, text: "§" });
      expect(sentence.length, construct).toBeGreaterThan(30);
    }
    for (const construct of [
      "and",
      "or",
      "sequence",
      "redirect",
      "variable",
      "substitution",
      "glob",
    ] as const) {
      expect(refusalSentence({ kind: "special", construct, text: "§" }), construct).toContain("§");
    }
  });

  it("words every other refusal", () => {
    expect(refusalSentence({ kind: "multiline" })).toBe(
      "One line only. Put a longer script in a file and name the file here.",
    );
    expect(refusalSentence({ kind: "tooLong" })).toBe("2000 characters at most.");
    expect(refusalSentence({ kind: "unclosed", quote: '"' })).toBe(
      `A " is opened and never closed. Close it; to pass a " itself, put it in single quotes, as in 'say "hi"'.`,
    );
    expect(refusalSentence({ kind: "unknownPlaceholder", name: "worktre" })).toBe(
      "{worktre} isn't one of Reviewer's values; All values lists them. To pass the braces as text, put them in quotes.",
    );
    expect(refusalSentence({ kind: "assignment", text: "a.b=c" })).toBe(
      "The line has to start with a program, and a program's name can't hold =.",
    );
    expect(refusalSentence({ kind: "assignment", text: "-a=b" })).toBe(
      "The line has to start with a program, and a program's name can't hold =.",
    );
    expect(refusalSentence({ kind: "relativeProgram", word: "tools/review" })).toBe(
      "Your command starts in the pull request's folder, so tools/review would be the pull request author's file of that name. Name a program on your PATH, or give its full path, starting with / or ~/.",
    );
    expect(refusalSentence({ kind: "programDash", word: "-x" })).toBe(
      "The line has to start with a program, and -x starts with -.",
    );
    expect(refusalSentence({ kind: "valueInProgram", name: "worktree" })).toBe(
      "The line has to start with a program of yours, not {worktree}. Name your program first and pass {worktree} to it.",
    );
    expect(refusalSentence({ kind: "emptyProgram" })).toBe(
      "The line has to start with a program, and the first argument is empty.",
    );
  });

  it("words each note", () => {
    expect(noteSentence({ kind: "literalBraces", name: "titel" })).toBe(
      "{titel} isn't one of Reviewer's values, so it stays as typed.",
    );
    expect(noteSentence({ kind: "noPrompt" })).toBe(
      "This line passes neither {prompt} nor {prompt_file}, so your agent gets the prompt only if your program reads REVIEWER_PROMPT_FILE.",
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
      proposeRefusalSentence({ code: "invalid", refusals: [{ kind: "multiline" }] }, ZSH),
    ).toBe("Not saved. One line only. Put a longer script in a file and name the file here.");
    expect(proposeRefusalSentence({ code: "empty" }, ZSH)).toBe(
      "Not saved: the line is empty. To stop running a command, press Remove.",
    );
    expect(proposeRefusalSentence({ code: "unshowable" }, ZSH)).toBe(
      "Not saved. The line holds a character the confirmation can't show as itself, such as a control character, or a zero-width space or joiner outside an emoji. Type the line again by hand.",
    );
    expect(proposeRefusalSentence({ code: "unexpected" }, ZSH)).toBe(
      "Not saved: Reviewer couldn't ask you to confirm it. Save again.",
    );
  });

  it("words why a saved line no longer runs", () => {
    expect(STORED_REFUSED_SENTENCE).toBe(
      "Reviewer no longer runs this saved command, so Review copies the prompt instead. Change the line and save it again, or remove it.",
    );
    expect(
      lineRefusalSentence({
        code: "invalid",
        refusals: [{ kind: "special", construct: "and", text: "&&" }],
      }),
    ).toBe(
      "&& runs a second command, and Reviewer runs one program. Put both commands in a script and name the script here.",
    );
  });
});

// Each refusal's way out, applied: the refused line, the rewrite its sentence advises, and that
// the rewrite is taken with the arguments the reader meant. A sentence whose advice does not work
// for the line that triggers it fails here, which is how `"Don't panic!"` told to use single quotes
// and `NAME=~/x` told to use quotes were found.
const HOME = "/Users/reader";
const VALUES = Object.fromEntries(COMMAND_VALUES.map((name) => [name, `<${name}>`])) as Record<
  CommandValueName,
  string
>;

describe("each refusal's advice, applied", () => {
  it.each<{ line: string; advice: string; rewrite: string; argv: readonly string[] }>([
    {
      line: "env CLAUDE_CONFIG_DIR=~/.claude-work claude {prompt_file}",
      advice: "write its full path, starting with /",
      rewrite: "env CLAUDE_CONFIG_DIR=/Users/reader/.claude-work claude {prompt_file}",
      argv: ["env", "CLAUDE_CONFIG_DIR=/Users/reader/.claude-work", "claude", "<prompt_file>"],
    },
    {
      line: "x a~b",
      advice: "for the character itself, put it in quotes",
      rewrite: "x 'a~b'",
      argv: ["x", "a~b"],
    },
    {
      line: 'say "Don\'t panic!"',
      advice: `"Don't panic"'!'`,
      rewrite: `say "Don't panic"'!'`,
      argv: ["say", "Don't panic!"],
    },
    { line: "x wow!", advice: "Put it in single quotes", rewrite: "x wow'!'", argv: ["x", "wow!"] },
    {
      line: "x 'it''s'",
      advice: `put it in double quotes, as in "it's"`,
      rewrite: `x "it's"`,
      argv: ["x", "it's"],
    },
    {
      line: "x 'a''b'",
      advice: "leave out the '' between them",
      rewrite: "x 'a'b",
      argv: ["x", "ab"],
    },
    {
      line: "x it's here",
      advice: `put it in double quotes, as in "it's"`,
      rewrite: `x "it's" here`,
      argv: ["x", "it's", "here"],
    },
    {
      line: 'x "say hi',
      advice: "Close it",
      rewrite: 'x "say hi"',
      argv: ["x", "say hi"],
    },
    {
      line: 'x "say \\"hi\\""',
      advice: 'a " inside single quotes',
      rewrite: `x 'say "hi"'`,
      argv: ["x", 'say "hi"'],
    },
    {
      line: "x a\\ b",
      advice: "put the text in quotes",
      rewrite: "x 'a b'",
      argv: ["x", "a b"],
    },
    { line: "x a==b", advice: "Put that = in quotes", rewrite: "x a='='b", argv: ["x", "a==b"] },
    { line: "x =ls", advice: "Put that = in quotes", rewrite: "x '=ls'", argv: ["x", "=ls"] },
    { line: "x a#b", advice: "put it in quotes", rewrite: "x 'a#b'", argv: ["x", "a#b"] },
    { line: "x *.md", advice: "put it in quotes", rewrite: "x '*.md'", argv: ["x", "*.md"] },
    { line: "x {a,b}", advice: "put them in quotes", rewrite: "x '{a,b}'", argv: ["x", "{a,b}"] },
    { line: "x (a)", advice: "put them in quotes", rewrite: "x '(a)'", argv: ["x", "(a)"] },
    {
      line: "x $PATH",
      advice: "put the text in single quotes",
      rewrite: "x '$PATH'",
      argv: ["x", "$PATH"],
    },
    {
      line: "$HOME/bin/review {prompt_file}",
      advice: "start the argument with ~/",
      rewrite: "~/bin/review {prompt_file}",
      argv: ["/Users/reader/bin/review", "<prompt_file>"],
    },
    { line: "x $title", advice: "{title}", rewrite: "x {title}", argv: ["x", "<title>"] },
    {
      line: "x {titel}",
      advice: "put them in quotes",
      rewrite: "x '{titel}'",
      argv: ["x", "{titel}"],
    },
    {
      line: "A=b review {prompt}",
      advice: "env A=b your-program",
      rewrite: "env A=b review {prompt}",
      argv: ["env", "A=b", "review", "<prompt>"],
    },
    {
      line: "tools/review {worktree}",
      advice: "starting with / or ~/",
      rewrite: "~/tools/review {worktree}",
      argv: ["/Users/reader/tools/review", "<worktree>"],
    },
    {
      line: "x {prompt} &",
      advice: "leave the & out",
      rewrite: "x {prompt}",
      argv: ["x", "<prompt>"],
    },
  ])("$line", ({ line, advice, rewrite, argv }) => {
    const refused = readCommand(line);
    if (refused.kind !== "refused") {
      throw new Error(`accepted: ${line}`);
    }
    const [first] = refused.refusals;
    expect(first === undefined ? "" : refusalSentence(first)).toContain(advice);
    const taken = readCommand(rewrite);
    if (taken.kind !== "accepted") {
      throw new Error(`the advice for ${line} is refused too: ${JSON.stringify(taken)}`);
    }
    expect(argvOf(taken.line, VALUES, HOME)).toEqual(argv);
  });
});

describe("checkLine", () => {
  it("says the shell is being asked, then what it said", () => {
    expect(checkLine({ kind: "checking" }, HERDR)).toEqual({
      sentence: "Saved. Checking that your shell finds review-in-herdr…",
      tone: "plain",
      checkAgain: false,
    });
    expect(
      checkLine(
        {
          kind: "found",
          program: "review-in-herdr",
          path: "/Users/lee/.local/bin/review-in-herdr",
        },
        HERDR,
      ),
    ).toEqual({
      sentence: "Saved. Review will start /Users/lee/.local/bin/review-in-herdr.",
      tone: "found",
      checkAgain: true,
    });
    // A long path keeps its first folder and its last ones, so the file's name is always there.
    expect(
      checkLine(
        {
          kind: "found",
          program: "claude",
          path: "/Users/lee/Library/Application Support/Toolbox/versions/2.3.1/node_modules/.bin/claude",
        },
        { program: "claude" },
      ).sentence,
    ).toBe("Saved. Review will start /Users/…/Toolbox/versions/2.3.1/node_modules/.bin/claude.");
    expect(checkLine({ kind: "notFound", program: "review-in-herdr" }, HERDR)).toEqual({
      sentence:
        "Your shell couldn't find a program named review-in-herdr when Reviewer last checked. Review still runs the line, which fails while review-in-herdr is missing. Check the name, and that it is on the PATH your terminal uses.",
      tone: "missing",
      checkAgain: true,
    });
    expect(checkLine({ kind: "alias", program: "review-in-herdr" }, HERDR)).toEqual({
      sentence:
        "review-in-herdr is an alias in your shell, and Review starts only programs, so its run would fail. Use the command the alias stands for, or put it in a script and name the script here.",
      tone: "missing",
      checkAgain: true,
    });
    expect(checkLine({ kind: "shell", program: "review" }, { program: "review" })).toEqual({
      sentence:
        "review is part of your shell, a function or one of the shell's own commands, and Review starts only programs, so it won't run your shell's review. Put what it does in a script and name the script here.",
      tone: "missing",
      checkAgain: true,
    });
    expect(
      checkLine({ kind: "unsafePath", program: "review-in-herdr", entries: ["."] }, HERDR),
    ).toEqual({
      sentence:
        "Your PATH holds \".\", a folder that isn't a full path. Your command starts in the pull request's folder, where that would find the author's files, so Review copies the prompt instead of running it. Take it out of your PATH in your shell's startup files, then press Check again.",
      tone: "missing",
      checkAgain: true,
    });
    expect(
      checkLine({ kind: "unsafePath", program: "x", entries: [".", "", "bin", "."] }, HERDR)
        .sentence,
    ).toContain('Your PATH holds ".", an empty entry and "bin", a folder');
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
    expect(commandName({ ...SAVED, command: null })).toEqual({ program: null });
    expect(commandName({ ...SAVED, command: '"my tool" {prompt}' })).toEqual({
      program: "my tool",
    });
    expect(queueCommandLine(SAVED)).toEqual({
      sentence: "Review and Re-review run review-in-herdr.",
      warning: false,
    });
    expect(
      queueCommandLine({
        ...SAVED,
        check: {
          kind: "found",
          program: "review-in-herdr",
          path: "/Users/lee/.local/bin/review-in-herdr",
        },
      }),
    ).toEqual({ sentence: "Review and Re-review run review-in-herdr.", warning: false });
  });

  it("warns when the login shell last said it can't find the program", () => {
    expect(queueCommandLine(MISSING)).toEqual({
      sentence:
        "Review and Re-review run review-in-herdr, but your shell couldn't find it when Reviewer last checked.",
      warning: true,
    });
  });

  it("warns when the login shell last said the program is only an alias", () => {
    expect(
      queueCommandLine({ ...SAVED, check: { kind: "alias", program: "review-in-herdr" } }),
    ).toEqual({
      sentence:
        "Review and Re-review run review-in-herdr, but it is an alias in your shell, which Review can't run.",
      warning: true,
    });
    expect(queueCommandLine({ ...SAVED, check: { kind: "shell", program: "x" } })).toEqual({
      sentence:
        "Review and Re-review run review-in-herdr, but it is part of your shell, which Review can't run.",
      warning: true,
    });
  });

  it("says Review copies while the PATH holds a folder that is not a full path", () => {
    const check = { kind: "unsafePath", program: "review-in-herdr", entries: ["."] } as const;
    expect(queueCommandLine({ ...SAVED, check: { ...check, entries: ["."] } })).toEqual({
      sentence:
        "Review and Re-review run review-in-herdr, but not while your PATH holds a folder that isn't a full path: they copy the prompt instead.",
      warning: true,
    });
    expect(dialogRunLine(runTarget({ ...SAVED, check: { ...check, entries: ["."] } }))).toBe(
      "Then Reviewer runs review-in-herdr. While your PATH holds a folder that isn't a full path, Review copies the prompt instead.",
    );
  });

  it("warns that Review copies when the saved line no longer runs", () => {
    expect(
      queueCommandLine({
        ...SAVED,
        command: null,
        refused: { text: "a && b", why: { code: "unshowable" } },
      }),
    ).toEqual({
      sentence: "Review copies the prompt: Reviewer no longer runs your saved command.",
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
    expect(missing).toEqual({ name: HERDR, trouble: "notFound" });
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
    const alias = runTarget({ ...SAVED, check: { kind: "alias", program: "review-in-herdr" } });
    expect(dialogRunLine(alias)).toBe(
      "Then Reviewer runs review-in-herdr. review-in-herdr is an alias in your shell, which Review can't run.",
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
