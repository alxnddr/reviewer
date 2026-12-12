import { describe, expect, it } from "vitest";
import {
  AGENT_COMMAND_MAX,
  argvOf,
  COMMAND_VALUES,
  readCommand,
  refusedAt,
  SPECIAL_CONSTRUCTS,
  type CommandValueName,
  type SpecialConstruct,
} from "../../../shared/agent-command";
import type { AgentCommandStatus, PassedOver } from "../../../shared/agent-command-ipc";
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
  check: {
    kind: "notFound",
    program: "review-in-herdr",
    searched: true,
    shellMeaning: null,
    passedOver: null,
  },
};
const HERDR = { program: "review-in-herdr" } as const;

describe("refusalSentence", () => {
  it("gives the commonest constructs words of their own, each with the way out", () => {
    const special = (construct: SpecialConstruct, text: string): string =>
      refusalSentence({ kind: "special", construct, text }, "x");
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
      `$HOME is a shell variable, and Reviewer reads no shell line. For your home folder, write ~/ at the start of an argument, outside any quotes, as in ~/"Application Support". Anywhere else in an argument, write the folder's full path, starting with /.`,
    );
    expect(
      refusalSentence(
        { kind: "special", construct: "variable", text: "$HOME" },
        'review "$HOME/x"',
      ),
    ).toBe(
      `$HOME is a shell variable, and Reviewer reads no shell line. For your home folder, write "$HOME/x" as ~/x.`,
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
    expect(refusalSentence({ kind: "assignment", text: "A=b" }, "x")).toBe(
      "A=b sets a variable in a shell, and Reviewer reads no shell line. To set one for your program, start with env: env A=b your-program …",
    );
  });

  it("words every construct, naming what the reader typed", () => {
    for (const construct of SPECIAL_CONSTRUCTS) {
      const sentence = refusalSentence({ kind: "special", construct, text: "§" }, "x");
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
      expect(refusalSentence({ kind: "special", construct, text: "§" }, "x"), construct).toContain(
        "§",
      );
    }
  });

  it("words every other refusal", () => {
    expect(refusalSentence({ kind: "multiline" }, "x")).toBe(
      "One line only. Put a longer script in a file and name the file here.",
    );
    expect(refusalSentence({ kind: "tooLong" }, "x")).toBe("2000 characters at most.");
    expect(refusalSentence({ kind: "unclosed", quote: '"' }, "x")).toBe(
      `A " is opened and never closed. Close it; to pass a " itself, put it in single quotes, as in 'say "hi"'.`,
    );
    expect(refusalSentence({ kind: "unknownPlaceholder", name: "worktre" }, "x")).toBe(
      "{worktre} isn't one of Reviewer's values; All values lists them. To pass the braces as text, put them in quotes.",
    );
    expect(refusalSentence({ kind: "assignment", text: "a.b=c" }, "x")).toBe(
      "The line has to start with a program, and a program's name can't hold =.",
    );
    expect(refusalSentence({ kind: "assignment", text: "-a=b" }, "x")).toBe(
      "The line has to start with a program, and a program's name can't hold =.",
    );
    expect(refusalSentence({ kind: "relativeProgram", word: "tools/review" }, "x")).toBe(
      "Your command starts in the pull request's folder, so tools/review would be the pull request author's file of that name. Name a program on your PATH, or give its full path, starting with / or ~/.",
    );
    expect(refusalSentence({ kind: "programDash", word: "-x" }, "x")).toBe(
      "The line has to start with a program, and -x starts with -. Put your program first and -x after it; for a program whose own name starts with -, give its full path, starting with / or ~/.",
    );
    expect(refusalSentence({ kind: "valueInProgram", name: "worktree" }, "x")).toBe(
      "The line has to start with a program of yours, not {worktree}. Name your program first and pass {worktree} to it.",
    );
    expect(refusalSentence({ kind: "emptyProgram" }, "x")).toBe(
      "The line has to start with a program, and the first argument is empty. Take out the empty quotes, or put your program's name inside them.",
    );
    expect(refusalSentence({ kind: "equals", word: "--set=a=b", at: "again" }, "x")).toBe(
      'An argument can hold one = outside quotes, because some zsh setups read a later one as a program to look up. Put everything after the first = in quotes: --set="a=b".',
    );
    expect(refusalSentence({ kind: "equals", word: "=ls", at: "start" }, "x")).toBe(
      'zsh reads an argument that starts with = as a program to look up, so =ls is /bin/ls. Put it in quotes: "=ls".',
    );
    // The reader's text holds quotes already: an example, not a rewrite that would guess.
    expect(refusalSentence({ kind: "equals", word: '--a=""=b', at: "again" }, "x")).toBe(
      'An argument can hold one = outside quotes, because some zsh setups read a later one as a program to look up. Put everything after the first = in quotes, as in --set="a=b".',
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
    expect(proposeRefusalSentence({ code: "cancelled" }, ZSH, "x")).toBe(
      "Not saved. Change it or save again.",
    );
    expect(proposeRefusalSentence({ code: "exposed" }, ZSH, "x")).toBe(
      "Not saved: commands are off for this run of Reviewer. Settings ▸ GitHub says why.",
    );
    expect(
      proposeRefusalSentence(
        { code: "shellUnsupported" },
        { name: "tcsh", family: "unsupported" },
        "x",
      ),
    ).toBe(
      "Reviewer runs commands in zsh, bash, fish or a POSIX shell such as sh or ksh, and your login shell is tcsh. Review copies the prompt.",
    );
    expect(
      proposeRefusalSentence({ code: "invalid", refusals: [{ kind: "multiline" }] }, ZSH, "x"),
    ).toBe("Not saved. One line only. Put a longer script in a file and name the file here.");
    expect(proposeRefusalSentence({ code: "empty" }, ZSH, "x")).toBe(
      "Not saved: the line is empty. To stop running a command, press Remove.",
    );
    expect(proposeRefusalSentence({ code: "unshowable" }, ZSH, "x")).toBe(
      "Not saved. The line holds a character the confirmation can't show as itself, such as a control character, or a zero-width space or joiner outside an emoji. Type the line again by hand.",
    );
    expect(proposeRefusalSentence({ code: "unexpected" }, ZSH, "x")).toBe(
      "Not saved: Reviewer couldn't ask you to confirm it. Save again.",
    );
  });

  it("words why a saved line no longer runs", () => {
    expect(STORED_REFUSED_SENTENCE).toBe(
      "Reviewer no longer runs this saved command, so Review copies the prompt instead. Change the line and save it again, or remove it.",
    );
    expect(
      lineRefusalSentence(
        {
          code: "invalid",
          refusals: [{ kind: "special", construct: "and", text: "&&" }],
        },
        "x && y",
      ),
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
    { line: "x a==b", advice: 'quotes: a="=b"', rewrite: 'x a="=b"', argv: ["x", "a==b"] },
    { line: "x =ls", advice: 'quotes: "=ls"', rewrite: 'x "=ls"', argv: ["x", "=ls"] },
    {
      line: "x --set=a=b",
      advice: 'quotes: --set="a=b"',
      rewrite: 'x --set="a=b"',
      argv: ["x", "--set=a=b"],
    },
    {
      line: "x x=a:=ls",
      advice: 'quotes: x="a:=ls"',
      rewrite: 'x x="a:=ls"',
      argv: ["x", "x=a:=ls"],
    },
    {
      line: "x --a={title}=b",
      advice: 'quotes: --a="{title}=b"',
      rewrite: 'x --a="{title}=b"',
      argv: ["x", "--a=<title>=b"],
    },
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
      advice: "write $HOME/bin/review as ~/bin/review",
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
    // The fourth verifier's three: a ' and a $ in one argument, a backslash-escaped space after
    // ~/, and a program starting with -.
    {
      line: 'claude -p "It\'s $5"',
      advice: `"It's "'$5'`,
      rewrite: `claude -p "It's "'$5'`,
      argv: ["claude", "-p", "It's $5"],
    },
    {
      line: "claude -p 'It's $5'",
      advice: `"It's "'$5'`,
      rewrite: `claude -p "It's "'$5'`,
      argv: ["claude", "-p", "It's $5"],
    },
    {
      line: "review ~/Library/Application\\ Support/x {worktree}",
      advice: '~/"Library/Application Support"',
      rewrite: 'review ~/"Library/Application Support/x" {worktree}',
      argv: ["review", "/Users/reader/Library/Application Support/x", "<worktree>"],
    },
    {
      line: "-x {title}",
      advice: "Put your program first and -x after it",
      rewrite: "review -x {title}",
      argv: ["review", "-x", "<title>"],
    },
    {
      line: "-x {title}",
      advice: "give its full path, starting with / or ~/",
      rewrite: "~/bin/-x {title}",
      argv: ["/Users/reader/bin/-x", "<title>"],
    },
  ])("$line", adviceWorks);
});

// The two shapes where advice that names a construct was taken and meant something else (the fifth
// verifier's): a refusal inside double quotes, where `~` is a `~`, and text whose plain rewrite
// makes a value's name. Here the rewrite is not written by the test: every sentence of the line says
// "write <typed> as <rewrite>", and <typed> is replaced by <rewrite> where the reading refused it
// (`refusedAt`), never at another place the line spells alike, as a reader would; the line that
// makes has to hand the program what the reader meant. The last two rows are the sixth verifier's:
// a `$HOME` in single quotes before the refused one, and an escaped value inside double quotes.
describe("each refusal's rewrite, applied as written, where a plainer reading would mean something else", () => {
  it.each<{ line: string; typed: string; advice: string; argv: readonly string[] }>([
    { line: 'review "$HOME/x"', typed: '"$HOME/x"', advice: "~/x", argv: ["review", `${HOME}/x`] },
    {
      line: 'review "${HOME}/Application Support/x" {title}',
      typed: '"${HOME}/Application Support/x"',
      advice: '~/"Application Support/x"',
      argv: ["review", `${HOME}/Application Support/x`, "<title>"],
    },
    {
      line: '"$HOME/bin/review" {worktree}',
      typed: '"$HOME/bin/review"',
      advice: "~/bin/review",
      argv: [`${HOME}/bin/review`, "<worktree>"],
    },
    { line: 'review "$HOME"', typed: '"$HOME"', advice: "~", argv: ["review", HOME] },
    { line: "review $HOME/x", typed: "$HOME/x", advice: "~/x", argv: ["review", `${HOME}/x`] },
    {
      line: 'review "$HOME/{title}.md"',
      typed: '"$HOME/{title}.md"',
      advice: "~/{title}.md",
      argv: ["review", `${HOME}/<title>.md`],
    },
    {
      line: "review \\{title\\}",
      typed: "\\{title\\}",
      advice: "'{'title'}'",
      argv: ["review", "{title}"],
    },
    {
      line: 'review "\\{prompt_file\\}"',
      typed: '"\\{prompt_file\\}"',
      advice: "'{'prompt_file'}'",
      argv: ["review", "{prompt_file}"],
    },
    {
      line: "review '\\{title}'",
      typed: "'\\{title}'",
      advice: "'{'title'}'",
      argv: ["review", "{title}"],
    },
    {
      line: `review 'a $HOME/x b' "$HOME/y"`,
      typed: '"$HOME/y"',
      advice: "~/y",
      argv: ["review", "a $HOME/x b", `${HOME}/y`],
    },
    {
      line: 'review "x \\{title\\} y"',
      typed: "\\{title\\}",
      advice: `"'{'title'}'"`,
      argv: ["review", "x {title} y"],
    },
  ])("$line", ({ line, typed, advice, argv }) => {
    const refused = readCommand(line);
    if (refused.kind !== "refused") {
      throw new Error(`accepted: ${line}`);
    }
    for (const refusal of refused.refusals) {
      expect(refusalSentence(refusal, line)).toContain(` write ${typed} as ${advice}.`);
    }
    const [first] = refused.refusals;
    const at = first?.kind === "special" ? refusedAt(line, first.construct, first.text) : null;
    const places = Array.from({ length: line.length }, (_, index) => index);
    const start = places.find(
      (index) =>
        line.startsWith(typed, index) && at !== null && index <= at && at < index + typed.length,
    );
    if (start === undefined) {
      throw new Error(`no ${typed} where ${line} is refused`);
    }
    const taken = readCommand(
      `${line.slice(0, start)}${advice}${line.slice(start + typed.length)}`,
    );
    if (taken.kind !== "accepted") {
      throw new Error(`the advice for ${line} is refused too: ${JSON.stringify(taken)}`);
    }
    expect(argvOf(taken.line, VALUES, HOME)).toEqual(argv);
  });
});

// The sixth verifier's first: a `$HOME` in the middle of a quoted argument, where no `~` gives the
// home. The sentence offers no rewrite, and its own way out, the full path, works.
it("offers no rewrite for $HOME in the middle of an argument, and its full-path way out works", () => {
  const line = 'review "a $HOME/x b"';
  const refused = readCommand(line);
  const [first] = refused.kind === "refused" ? refused.refusals : [];
  if (first === undefined) {
    throw new Error(`accepted: ${line}`);
  }
  expect(refusalSentence(first, line)).toBe(
    `$HOME is a shell variable, and Reviewer reads no shell line. For your home folder, write ~/ at the start of an argument, outside any quotes, as in ~/"Application Support". Anywhere else in an argument, write the folder's full path, starting with /.`,
  );
  adviceWorks({
    line,
    advice: "Anywhere else in an argument, write the folder's full path",
    rewrite: `review "a ${HOME}/x b"`,
    argv: ["review", `a ${HOME}/x b`],
  });
});

type AdviceRow = { line: string; advice: string; rewrite: string; argv: readonly string[] };

function adviceWorks({ line, advice, rewrite, argv }: AdviceRow): void {
  const refused = readCommand(line);
  if (refused.kind !== "refused") {
    throw new Error(`accepted: ${line}`);
  }
  const [first] = refused.refusals;
  expect(first === undefined ? "" : refusalSentence(first, line)).toContain(advice);
  const taken = readCommand(rewrite);
  if (taken.kind !== "accepted") {
    throw new Error(`the advice for ${line} is refused too: ${JSON.stringify(taken)}`);
  }
  expect(argvOf(taken.line, VALUES, HOME)).toEqual(argv);
}

const KEEP_HOME = "Keep a leading ~/ outside the quotes";
const IN_PARTS = "quote each part on its own";
const LONG = "a".repeat(AGENT_COMMAND_MAX);

// Each refusal kind again, beside the two neighbours that broke advice written for the simplest
// line: a ' in the same argument, and an argument that starts with ~/. A way out that quotes text
// must say how to keep both; one that names a script or a program must still be a line the reading
// takes with them in it.
describe("each refusal's advice, applied beside a ' and a leading ~/", () => {
  it.each<AdviceRow & { kind: string }>([
    // Unclosed quotes.
    {
      kind: "unclosed '",
      line: "x it's $5",
      advice: IN_PARTS,
      rewrite: `x "it's "'$5'`,
      argv: ["x", "it's $5"],
    },
    {
      kind: "unclosed '",
      line: "x ~/it's",
      advice: KEEP_HOME,
      rewrite: `x ~/"it's"`,
      argv: ["x", `${HOME}/it's`],
    },
    {
      kind: 'unclosed "',
      line: `x "it's`,
      advice: "Close it",
      rewrite: `x "it's"`,
      argv: ["x", "it's"],
    },
    {
      kind: 'unclosed "',
      line: `x ~/"a b`,
      advice: "Close it",
      rewrite: `x ~/"a b"`,
      argv: ["x", `${HOME}/a b`],
    },
    // The = rule.
    {
      kind: "= at the start",
      line: `x ="it's"`,
      advice: 'as in "=ls"',
      rewrite: `x "=it's"`,
      argv: ["x", "=it's"],
    },
    {
      kind: "= at the start",
      line: "x ~/a =b",
      advice: KEEP_HOME,
      rewrite: 'x ~/a "=b"',
      argv: ["x", `${HOME}/a`, "=b"],
    },
    {
      kind: "a second =",
      line: `x --msg="it's"=ok`,
      advice: 'as in --set="a=b"',
      rewrite: `x --msg="it's=ok"`,
      argv: ["x", "--msg=it's=ok"],
    },
    {
      kind: "a second =",
      line: "x ~/a=b=c",
      advice: 'quotes: ~/a="b=c"',
      rewrite: 'x ~/a="b=c"',
      argv: ["x", `${HOME}/a=b=c`],
    },
    // What quotes keep as text.
    {
      kind: "variable",
      line: `x "it's $dir"`,
      advice: IN_PARTS,
      rewrite: `x "it's "'$dir'`,
      argv: ["x", "it's $dir"],
    },
    {
      kind: "variable",
      line: "x ~/$dir",
      advice: KEEP_HOME,
      rewrite: "x ~/'$dir'",
      argv: ["x", `${HOME}/$dir`],
    },
    {
      kind: "history",
      line: `x "it's done!"`,
      advice: IN_PARTS,
      rewrite: `x "it's done"'!'`,
      argv: ["x", "it's done!"],
    },
    {
      kind: "history",
      line: "x ~/wow!",
      advice: KEEP_HOME,
      rewrite: "x ~/wow'!'",
      argv: ["x", `${HOME}/wow!`],
    },
    {
      kind: "doubledQuote",
      line: "x 'a''$b'",
      advice: IN_PARTS,
      rewrite: `x "a'"'$b'`,
      argv: ["x", "a'$b"],
    },
    {
      kind: "doubledQuote",
      line: "x ~/'a''b'",
      advice: KEEP_HOME,
      rewrite: `x ~/"a'b"`,
      argv: ["x", `${HOME}/a'b`],
    },
    {
      kind: "subshell",
      line: `x "it's"(a)`,
      advice: "put them in quotes",
      rewrite: `x "it's(a)"`,
      argv: ["x", "it's(a)"],
    },
    {
      kind: "subshell",
      line: "x ~/(a)",
      advice: KEEP_HOME,
      rewrite: 'x ~/"(a)"',
      argv: ["x", `${HOME}/(a)`],
    },
    {
      kind: "backslash",
      line: "x it\\'s",
      advice: "a ' inside double quotes",
      rewrite: `x "it's"`,
      argv: ["x", "it's"],
    },
    {
      kind: "backslash",
      line: "x ~/a\\ b",
      advice: KEEP_HOME,
      rewrite: 'x ~/"a b"',
      argv: ["x", `${HOME}/a b`],
    },
    {
      kind: "glob",
      line: `x "it's"*`,
      advice: "put it in quotes",
      rewrite: `x "it's*"`,
      argv: ["x", "it's*"],
    },
    {
      kind: "glob",
      line: "x ~/*.md",
      advice: KEEP_HOME,
      rewrite: 'x ~/"*.md"',
      argv: ["x", `${HOME}/*.md`],
    },
    {
      kind: "comment",
      line: `x "it's"#1`,
      advice: "put it in quotes",
      rewrite: `x "it's#1"`,
      argv: ["x", "it's#1"],
    },
    {
      kind: "comment",
      line: "x ~/#notes",
      advice: KEEP_HOME,
      rewrite: 'x ~/"#notes"',
      argv: ["x", `${HOME}/#notes`],
    },
    {
      kind: "tilde",
      line: `x "it's"~`,
      advice: "put it in quotes",
      rewrite: `x "it's~"`,
      argv: ["x", "it's~"],
    },
    {
      kind: "tilde",
      line: "x ~/a~b",
      advice: KEEP_HOME,
      rewrite: 'x ~/"a~b"',
      argv: ["x", `${HOME}/a~b`],
    },
    {
      kind: "braces",
      line: `x "it's"{a,b}`,
      advice: "put them in quotes",
      rewrite: `x "it's{a,b}"`,
      argv: ["x", "it's{a,b}"],
    },
    {
      kind: "braces",
      line: "x ~/{a,b}",
      advice: KEEP_HOME,
      rewrite: 'x ~/"{a,b}"',
      argv: ["x", `${HOME}/{a,b}`],
    },
    {
      kind: "unknownPlaceholder",
      line: `x "it's"{titel}`,
      advice: "put them in quotes",
      rewrite: `x "it's{titel}"`,
      argv: ["x", "it's{titel}"],
    },
    {
      kind: "unknownPlaceholder",
      line: "x ~/{titel}",
      advice: KEEP_HOME,
      rewrite: 'x ~/"{titel}"',
      argv: ["x", `${HOME}/{titel}`],
    },
    // What a script, or another line, is the way out of.
    {
      kind: "and",
      line: `x "it's" && y`,
      advice: "Put both commands in a script",
      rewrite: `my-script "it's"`,
      argv: ["my-script", "it's"],
    },
    {
      kind: "and",
      line: "x ~/a && y",
      advice: "Put both commands in a script",
      rewrite: "my-script ~/a",
      argv: ["my-script", `${HOME}/a`],
    },
    {
      kind: "or",
      line: `x "it's" || y`,
      advice: "Put both commands in a script",
      rewrite: `my-script "it's"`,
      argv: ["my-script", "it's"],
    },
    {
      kind: "or",
      line: "x ~/a || y",
      advice: "Put both commands in a script",
      rewrite: "my-script ~/a",
      argv: ["my-script", `${HOME}/a`],
    },
    {
      kind: "sequence",
      line: `x "it's"; y`,
      advice: "Put both commands in a script",
      rewrite: `my-script "it's"`,
      argv: ["my-script", "it's"],
    },
    {
      kind: "sequence",
      line: "x ~/a; y",
      advice: "Put both commands in a script",
      rewrite: "my-script ~/a",
      argv: ["my-script", `${HOME}/a`],
    },
    {
      kind: "pipe",
      line: `x "it's" | y`,
      advice: "Put the pipeline in a script",
      rewrite: `my-script "it's"`,
      argv: ["my-script", "it's"],
    },
    {
      kind: "pipe",
      line: "x ~/a | y",
      advice: "Put the pipeline in a script",
      rewrite: "my-script ~/a",
      argv: ["my-script", `${HOME}/a`],
    },
    {
      kind: "background",
      line: `x "it's" &`,
      advice: "leave the & out",
      rewrite: `x "it's"`,
      argv: ["x", "it's"],
    },
    {
      kind: "background",
      line: "x ~/a &",
      advice: "leave the & out",
      rewrite: "x ~/a",
      argv: ["x", `${HOME}/a`],
    },
    {
      kind: "redirect",
      line: `x "it's" > out`,
      advice: "use a script",
      rewrite: `my-script "it's"`,
      argv: ["my-script", "it's"],
    },
    {
      kind: "redirect",
      line: "x ~/a > out",
      advice: "use a script",
      rewrite: "my-script ~/a",
      argv: ["my-script", `${HOME}/a`],
    },
    {
      kind: "substitution",
      line: `x "it's" $(date)`,
      advice: "Do that in a script",
      rewrite: `my-script "it's"`,
      argv: ["my-script", "it's"],
    },
    {
      kind: "substitution",
      line: "x ~/a `date`",
      advice: "Do that in a script",
      rewrite: "my-script ~/a",
      argv: ["my-script", `${HOME}/a`],
    },
    {
      kind: "control",
      line: `x "it's"\u0001`,
      advice: "Type the line again by hand",
      rewrite: `x "it's"`,
      argv: ["x", "it's"],
    },
    {
      kind: "control",
      line: "x ~/a\u0001",
      advice: "Type the line again by hand",
      rewrite: "x ~/a",
      argv: ["x", `${HOME}/a`],
    },
    {
      kind: "multiline",
      line: `x "it's"\ny`,
      advice: "name the file here",
      rewrite: `my-script "it's"`,
      argv: ["my-script", "it's"],
    },
    {
      kind: "multiline",
      line: "x ~/a\ny",
      advice: "name the file here",
      rewrite: "my-script ~/a",
      argv: ["my-script", `${HOME}/a`],
    },
    {
      kind: "tooLong",
      line: `x "it's" ${LONG}`,
      advice: "2000 characters at most",
      rewrite: `x "it's"`,
      argv: ["x", "it's"],
    },
    {
      kind: "tooLong",
      line: `x ~/a ${LONG}`,
      advice: "2000 characters at most",
      rewrite: "x ~/a",
      argv: ["x", `${HOME}/a`],
    },
    // The program word.
    {
      kind: "assignment",
      line: `A="it's" review`,
      advice: `env A="it's" your-program`,
      rewrite: `env A="it's" review`,
      argv: ["env", "A=it's", "review"],
    },
    {
      kind: "assignment",
      line: "A=b ~/review",
      advice: "env A=b your-program",
      rewrite: "env A=b ~/review",
      argv: ["env", "A=b", `${HOME}/review`],
    },
    {
      kind: "relativeProgram",
      line: `tools/review "it's"`,
      advice: "starting with / or ~/",
      rewrite: `~/tools/review "it's"`,
      argv: [`${HOME}/tools/review`, "it's"],
    },
    {
      kind: "relativeProgram",
      line: "tools/review ~/x",
      advice: "starting with / or ~/",
      rewrite: "~/tools/review ~/x",
      argv: [`${HOME}/tools/review`, `${HOME}/x`],
    },
    {
      kind: "programDash",
      line: `-x "it's"`,
      advice: "Put your program first",
      rewrite: `review -x "it's"`,
      argv: ["review", "-x", "it's"],
    },
    {
      kind: "programDash",
      line: "-x ~/a",
      advice: "Put your program first",
      rewrite: "review -x ~/a",
      argv: ["review", "-x", `${HOME}/a`],
    },
    {
      kind: "valueInProgram",
      line: `{worktree}/run.sh "it's"`,
      advice: "Name your program first",
      rewrite: `run {worktree} "it's"`,
      argv: ["run", "<worktree>", "it's"],
    },
    {
      kind: "valueInProgram",
      line: "{worktree}/run.sh ~/a",
      advice: "Name your program first",
      rewrite: "run {worktree} ~/a",
      argv: ["run", "<worktree>", `${HOME}/a`],
    },
    {
      kind: "emptyProgram",
      line: `'' "it's"`,
      advice: "Take out the empty quotes",
      rewrite: `review "it's"`,
      argv: ["review", "it's"],
    },
    {
      kind: "emptyProgram",
      line: `"" ~/a`,
      advice: "Take out the empty quotes",
      rewrite: "review ~/a",
      argv: ["review", `${HOME}/a`],
    },
  ])("$kind: $line", adviceWorks);
});

describe("checkLine", () => {
  const found = (path: string, shellMeaning: "alias" | "shell" | null = null) =>
    ({ kind: "found", program: "review-in-herdr", path, shellMeaning }) as const;
  /** No file to start for a name `env` looked up along the PATH. */
  const notFound = (
    program: string,
    shellMeaning: "alias" | "shell" | null,
    passedOver: PassedOver | null = null,
  ) => ({ kind: "notFound", program, searched: true, shellMeaning, passedOver }) as const;
  /** No file to start at a path `env` was handed. */
  const notAt = (program: string, passedOver: PassedOver | null = null) =>
    ({ kind: "notFound", program, searched: false, shellMeaning: null, passedOver }) as const;

  it("says the check is out, then names the file Review will start", () => {
    expect(checkLine({ kind: "checking" }, HERDR)).toEqual({
      sentence: "Saved. Checking which file review-in-herdr is…",
      tone: "plain",
      checkAgain: false,
    });
    expect(checkLine(found("/Users/lee/.local/bin/review-in-herdr"), HERDR)).toEqual({
      sentence: "Saved. Review will start /Users/lee/.local/bin/review-in-herdr.",
      tone: "found",
      checkAgain: true,
    });
    // A long path keeps its first folder and its last ones, so the file's name is always there.
    expect(
      checkLine(
        found(
          "/Users/lee/Library/Application Support/Toolbox/versions/2.3.1/node_modules/.bin/claude",
        ),
        { program: "claude" },
      ).sentence,
    ).toBe("Saved. Review will start /Users/…/Toolbox/versions/2.3.1/node_modules/.bin/claude.");
  });

  it("says the file is what Review starts when the shell also has an alias or its own of the name", () => {
    expect(checkLine(found("/opt/bin/review-in-herdr", "alias"), HERDR)).toEqual({
      sentence:
        "Saved. Review will start /opt/bin/review-in-herdr. Your shell also has an alias named review-in-herdr, which a terminal would run instead; Review never runs an alias. To run what the alias does, put it in a script and name the script here.",
      tone: "found",
      checkAgain: true,
    });
    expect(
      checkLine({ ...found("/bin/echo", "shell"), program: "echo" }, { program: "echo" }).sentence,
    ).toBe(
      "Saved. Review will start /bin/echo. Your shell also has its own echo, a function or a command built into it, which a terminal would run instead; Review never runs it. To run that, put it in a script and name the script here.",
    );
  });

  it("says why there is no file to start: none, an alias, part of the shell, or one passed over", () => {
    expect(checkLine(notFound("review-in-herdr", null), HERDR)).toEqual({
      sentence:
        "No folder on your PATH holds a program named review-in-herdr, so Review's run would fail. Check the name, and that it is on the PATH your terminal uses.",
      tone: "missing",
      checkAgain: true,
    });
    expect(checkLine(notFound("review-in-herdr", "alias"), HERDR).sentence).toBe(
      "review-in-herdr is an alias in your shell, and no folder on your PATH holds a program of that name. Review starts only programs, never an alias, so its run would fail. Put what the alias does in a script and name the script here.",
    );
    expect(checkLine(notFound("review", "shell"), { program: "review" }).sentence).toBe(
      "review is part of your shell, a function or a command built into it, and no folder on your PATH holds a program of that name. Review starts only programs, so its run would fail. Put what it does in a script and name the script here.",
    );
    expect(
      checkLine(
        notFound("review-in-herdr", null, {
          path: "/opt/bin/review-in-herdr",
          why: "notExecutable",
        }),
        HERDR,
      ).sentence,
    ).toBe(
      "/opt/bin/review-in-herdr isn't executable, and no other folder on your PATH holds a program named review-in-herdr, so Review's run would fail. Make it executable with chmod +x.",
    );
    expect(
      checkLine(notFound("tool", "alias", { path: "/opt/bin/tool", why: "folder" }), {
        program: "tool",
      }).sentence,
    ).toBe(
      "/opt/bin/tool is a folder, not a program, and no other folder on your PATH holds a program named tool, so Review's run would fail. Check the name. tool is also an alias in your shell, which Review never runs.",
    );
    expect(
      checkLine(
        notAt("~/bin/review", {
          path: "/Users/lee/bin/review",
          why: "interpreterMissing",
        }),
        { program: "~/bin/review" },
      ).sentence,
    ).toBe(
      "/Users/lee/bin/review is a script whose #! line names a program that isn't there, so Review's run would fail. Fix its first line.",
    );
    expect(checkLine(notAt("~/bin/review"), { program: "~/bin/review" }).sentence).toBe(
      "There's no file at ~/bin/review, so Review's run would fail. Check the path.",
    );
  });

  // `~` alone has no / as typed, and is the home's path to env, which looks nothing up for it: the
  // sentence follows main's answer (`searched`), so the home reads as the folder it is.
  it("says the home is a folder, not a program, for ~ and ~/, and looks a bare name up", () => {
    const home: PassedOver = { path: "/Users/lee", why: "folder" };
    expect(checkLine(notAt("~", home), { program: "~" }).sentence).toBe(
      "/Users/lee is a folder, not a program, so Review's run would fail. Check the name.",
    );
    expect(
      checkLine(notAt("~/", { path: "/Users/lee/", why: "folder" }), { program: "~/" }).sentence,
    ).toBe("/Users/lee/ is a folder, not a program, so Review's run would fail. Check the name.");
    expect(
      checkLine(notFound("tool", null, { path: "/opt/bin/tool", why: "folder" }), {
        program: "tool",
      }).sentence,
    ).toBe(
      "/opt/bin/tool is a folder, not a program, and no other folder on your PATH holds a program named tool, so Review's run would fail. Check the name.",
    );
  });

  it("names the PATH folders that stop Review, and the rest", () => {
    expect(
      checkLine(
        {
          kind: "unsafePath",
          program: "review-in-herdr",
          entries: [{ entry: ".", why: "notFull" }],
        },
        HERDR,
      ),
    ).toEqual({
      sentence:
        "Your PATH holds \".\", a folder that isn't a full path. Your command starts in the pull request's folder, where that would find the author's files, so Review copies the prompt instead of running it. Take it out of your PATH in your shell's startup files.",
      tone: "missing",
      checkAgain: true,
    });
    const entries = [".", "", "bin", "."].map((entry) => ({ entry, why: "notFull" }) as const);
    expect(checkLine({ kind: "unsafePath", program: "x", entries }, HERDR).sentence).toContain(
      'Your PATH holds ".", an empty entry and "bin", folders that aren\'t full paths.',
    );
    expect(checkLine({ kind: "noAnswer" }, HERDR)).toEqual({
      sentence: "Your login shell didn't answer in time when Reviewer asked it for its PATH.",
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
          shellMeaning: null,
        },
      }),
    ).toEqual({ sentence: "Review and Re-review run review-in-herdr.", warning: false });
  });

  it("warns when the last check found no program file to start, whatever the shell makes of it", () => {
    const warning = {
      sentence:
        "Review and Re-review run review-in-herdr, but when Reviewer last checked, there was no program of that name to start.",
      warning: true,
    };
    expect(queueCommandLine(MISSING)).toEqual(warning);
    for (const shellMeaning of ["alias", "shell"] as const) {
      expect(
        queueCommandLine({
          ...SAVED,
          check: {
            kind: "notFound",
            program: "review-in-herdr",
            searched: true,
            shellMeaning,
            passedOver: null,
          },
        }),
      ).toEqual(warning);
    }
    // A file found beside an alias is no trouble: Review starts the file.
    expect(
      queueCommandLine({
        ...SAVED,
        check: { kind: "found", program: "x", path: "/opt/x", shellMeaning: "alias" },
      }),
    ).toEqual({ sentence: "Review and Re-review run review-in-herdr.", warning: false });
  });

  it("says Review copies while the PATH holds a folder that is not a full path", () => {
    const check: AgentCommandStatus["check"] = {
      kind: "unsafePath",
      program: "review-in-herdr",
      entries: [{ entry: ".", why: "notFull" }],
    };
    expect(queueCommandLine({ ...SAVED, check })).toEqual({
      sentence:
        "Review and Re-review run review-in-herdr, but not while your PATH holds a folder that isn't a full path: they copy the prompt instead.",
      warning: true,
    });
    expect(dialogRunLine(runTarget({ ...SAVED, check }))).toBe(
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
    const note =
      " When Reviewer last checked, there was no program named review-in-herdr to start.";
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
