import { describe, expect, it } from "vitest";
import {
  argvOf,
  COMMAND_VALUES,
  SPECIAL_CONSTRUCTS,
  type CommandValueName,
  type SpecialConstruct,
} from "../../../shared/agent-command";
import { readCommand, refusedAt } from "../../../shared/agent-command-read";
import {
  lineRefusalSentence,
  offSentence,
  proposeRefusalSentence,
  refusalSentence,
} from "./agent-command-refusal-words";

const ZSH = { name: "zsh", family: "zsh" } as const;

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
});

describe("a refused line and a refused save", () => {
  it("words a refused line by its first refusal, and a refused save after Not saved", () => {
    expect(
      proposeRefusalSentence({ code: "invalid", refusals: [{ kind: "multiline" }] }, ZSH, "x"),
    ).toBe("Not saved. One line only. Put a longer script in a file and name the file here.");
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

  it("words why this run will not run a command, in the row", () => {
    expect(offSentence({ kind: "exposed" }, ZSH)).toBe(
      "Commands are off for this run of Reviewer, so Review copies the prompt. Settings ▸ GitHub says why.",
    );
  });
});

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
