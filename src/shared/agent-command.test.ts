import { describe, expect, it } from "vitest";
import {
  AGENT_COMMAND_MAX,
  argvOf,
  COMMAND_VALUES,
  commandLabel,
  programOf,
  readCommand,
  refusedAt,
  shellFamily,
  variableOf,
  type CommandRefusal,
  type CommandValueName,
} from "./agent-command";
import { PullRequest } from "./pull-request";

// The grammar by example: what `readCommand` accepts and the argument list `argvOf` makes of it,
// and each refusal with the text it names. Whether a shell reads an accepted line the same way is
// `agent-command-shells.test.ts`'s claim, held against the real shells.

const HOME = "/Users/reader";

/** Each value as `<name>`, so an argument shows where its values went. */
function valuesBy(valueOf: (name: CommandValueName) => string): Record<CommandValueName, string> {
  return {
    worktree: valueOf("worktree"),
    prompt_file: valueOf("prompt_file"),
    prompt: valueOf("prompt"),
    title: valueOf("title"),
    label: valueOf("label"),
    pr: valueOf("pr"),
    base: valueOf("base"),
    head: valueOf("head"),
    since: valueOf("since"),
    history: valueOf("history"),
    author: valueOf("author"),
    kind: valueOf("kind"),
    focus: valueOf("focus"),
  };
}

const VALUES = valuesBy((name) => `<${name}>`);

function argv(text: string): readonly string[] {
  const reading = readCommand(text);
  if (reading.kind !== "accepted") {
    throw new Error(`not accepted: ${JSON.stringify(reading)}`);
  }
  return argvOf(reading.line, VALUES, HOME);
}

function refusals(text: string): readonly CommandRefusal[] {
  const reading = readCommand(text);
  return reading.kind === "refused" ? reading.refusals : [];
}

describe("readCommand: what it accepts, and the arguments it makes", () => {
  it.each<[string, readonly string[]]>([
    [
      "my-review {worktree} {prompt_file} {title}",
      ["my-review", "<worktree>", "<prompt_file>", "<title>"],
    ],
    [
      'claude --bg --name {label} "Read {prompt_file} and do what it says."',
      ["claude", "--bg", "--name", "<label>", "Read <prompt_file> and do what it says."],
    ],
    [
      "review-in-herdr {worktree} {prompt_file} {title}",
      ["review-in-herdr", "<worktree>", "<prompt_file>", "<title>"],
    ],
    ['x "PR: {title}"', ["x", "PR: <title>"]],
    [`x 'a b'"c d"e`, ["x", "a bc de"]],
    [`x '' "" ""''`, ["x", "", "", ""]],
    ["x --flag={title} a=b a,b:c%d+e@f", ["x", "--flag=<title>", "a=b", "a,b:c%d+e@f"]],
    ["x {title}{base} pre{head}post", ["x", "<title><base>", "pre<head>post"]],
    ["  x\t {title}  ", ["x", "<title>"]],
    [`x "a;b|c&d>e<f(g)h*i?j[k]l#m^n~o{p}q=r's"`, ["x", "a;b|c&d>e<f(g)h*i?j[k]l#m^n~o{p}q=r's"]],
    [`x 'a"$b\`c!d'`, ["x", 'a"$b`c!d']],
    ["~/bin/review {title}", [`${HOME}/bin/review`, "<title>"]],
    ["x ~ ~/y", ["x", HOME, `${HOME}/y`]],
    ["x naïve 漢字 🦊", ["x", "naïve", "漢字", "🦊"]],
    ['x -n "{since}"', ["x", "-n", "<since>"]],
    ["env A=b review {prompt}", ["env", "A=b", "review", "<prompt>"]],
    ['"my tool" x', ["my tool", "x"]],
  ])("%s", (line, expected) => {
    expect(argv(line)).toEqual(expected);
  });

  it("names the program as typed, ~ kept, and every value the line uses", () => {
    const reading = readCommand("~/bin/x {title} '{base}' {title}");
    expect(reading.kind === "accepted" && reading.program).toBe("~/bin/x");
    expect(reading.kind === "accepted" && [...reading.uses]).toEqual(["title", "base"]);
  });

  it("keeps a value one argument whatever it holds, the empty string included", () => {
    const reading = readCommand("x {title} a{base}b {since}");
    if (reading.kind !== "accepted") {
      throw new Error("not accepted");
    }
    const values = { ...VALUES, title: "a b  $(c) *", base: `'"`, since: "" };
    expect(argvOf(reading.line, values, HOME)).toEqual(["x", "a b  $(c) *", `a'"b`, ""]);
  });

  it("reads a line of blanks as empty", () => {
    expect(readCommand("").kind).toBe("empty");
    expect(readCommand(" \t ").kind).toBe("empty");
  });

  it("notes a line that passes no prompt, and a {name} in quotes that is no value", () => {
    const reading = readCommand(`x {title} '{titel}' "{titel}"`);
    expect(reading.kind === "accepted" && reading.notes).toEqual([
      { kind: "literalBraces", name: "titel" },
      { kind: "noPrompt" },
    ]);
    expect(argv("x '{titel}' {prompt}")).toEqual(["x", "{titel}", "<prompt>"]);
    const passes = readCommand("x {prompt_file}");
    expect(passes.kind === "accepted" && passes.notes).toEqual([]);
  });
});

// The program word is what main hands `/usr/bin/env` after `--` (`main/agent-command/shell.ts`),
// so each of these is refused for what `env`, or the check that asks the shell about the name,
// would make of it; `agent-command-shells.test.ts` runs the real `env` on the first.
describe("readCommand: the program word, as env reads it", () => {
  it("holds no =, because env sets NAME=value as a variable even after --", () => {
    expect(refusals("A=b review")).toEqual([{ kind: "assignment", text: "A=b" }]);
    expect(refusals("'a=b' review")).toEqual([{ kind: "assignment", text: "'a=b'" }]);
    expect(refusals("review=1 x")).toEqual([{ kind: "assignment", text: "review=1" }]);
  });

  it("does not start with -, which env reads as its option without the --, and the check's alias and command -v as theirs", () => {
    expect(refusals("-i review")).toEqual([{ kind: "programDash", word: "-i" }]);
    expect(refusals("'-x' y")).toEqual([{ kind: "programDash", word: "-x" }]);
  });

  it("holds no value, which could be either, or a path into the pull request", () => {
    expect(refusals("{title} x")[0]).toEqual({ kind: "valueInProgram", name: "title" });
    expect(refusals("x{base} y")).toEqual([{ kind: "valueInProgram", name: "base" }]);
  });

  it("is a bare name or a full path: a relative one would be found in the pull request's folder", () => {
    expect(argv("review x")[0]).toBe("review");
    expect(argv("/opt/tools/review x")[0]).toBe("/opt/tools/review");
    expect(argv("~/bin/review x")[0]).toBe(`${HOME}/bin/review`);
    expect(refusals("bin/review x")).toEqual([{ kind: "relativeProgram", word: "bin/review" }]);
    expect(refusals("../review x")).toEqual([{ kind: "relativeProgram", word: "../review" }]);
  });

  it("refuses no shell word by name: the login shell's check answers those, and env starts only a file", () => {
    for (const word of ["if", "time", "noglob", "export", "typeset", "eval", "exec", "."]) {
      expect(readCommand(`${word} x {prompt}`).kind).toBe("accepted");
    }
  });
});

describe("readCommand: what it refuses, by name", () => {
  it.each<[string, CommandRefusal]>([
    ["x && y", { kind: "special", construct: "and", text: "&&" }],
    ["x || y", { kind: "special", construct: "or", text: "||" }],
    ["x | y", { kind: "special", construct: "pipe", text: "|" }],
    ["x &", { kind: "special", construct: "background", text: "&" }],
    ["x; y", { kind: "special", construct: "sequence", text: ";" }],
    ["x > out", { kind: "special", construct: "redirect", text: ">" }],
    ["x 2>&1", { kind: "special", construct: "redirect", text: ">&" }],
    ["x < in", { kind: "special", construct: "redirect", text: "<" }],
    ["x (y)", { kind: "special", construct: "subshell", text: "(" }],
    ["x $HOME", { kind: "special", construct: "variable", text: "$HOME" }],
    ['x "$HOME"', { kind: "special", construct: "variable", text: "$HOME" }],
    ["x ${title}", { kind: "special", construct: "variable", text: "${title}" }],
    ["x $1", { kind: "special", construct: "variable", text: "$1" }],
    ["x $(date)", { kind: "special", construct: "substitution", text: "$(" }],
    ["x `date`", { kind: "special", construct: "substitution", text: "`" }],
    ['x "`date`"', { kind: "special", construct: "substitution", text: "`" }],
    ["x a\\ b", { kind: "special", construct: "backslash", text: "\\" }],
    ["x 'a\\b'", { kind: "special", construct: "backslash", text: "\\" }],
    ['x "a\\b"', { kind: "special", construct: "backslash", text: "\\" }],
    ["x *.md", { kind: "special", construct: "glob", text: "*" }],
    ["x a?", { kind: "special", construct: "glob", text: "?" }],
    ["x a[b", { kind: "special", construct: "glob", text: "[" }],
    ["x a^b", { kind: "special", construct: "glob", text: "^" }],
    ["x #note", { kind: "special", construct: "comment", text: "#" }],
    ["x a!", { kind: "special", construct: "history", text: "!" }],
    ['x "a!"', { kind: "special", construct: "history", text: "!" }],
    ["x a~b", { kind: "special", construct: "tilde", text: "~" }],
    ["x ~root", { kind: "special", construct: "tilde", text: "~" }],
    ['x ""~/a', { kind: "special", construct: "tilde", text: "~" }],
    ["x {a,b}", { kind: "special", construct: "braces", text: "{" }],
    // zsh's rc_quotes and magic_equal_subst: see readCommand.
    ["x 'it''s'", { kind: "special", construct: "doubledQuote", text: "''" }],
    [`x ''''`, { kind: "special", construct: "doubledQuote", text: "''" }],
    ["x a==ls", { kind: "equals", word: "a==ls", at: "again" }],
    ['x --a=""=ls', { kind: "equals", word: '--a=""=ls', at: "again" }],
    ["x x=a:=ls", { kind: "equals", word: "x=a:=ls", at: "again" }],
    ["x --set=a=b", { kind: "equals", word: "--set=a=b", at: "again" }],
    ["x =ls", { kind: "equals", word: "=ls", at: "start" }],
    ['x ""=ls', { kind: "equals", word: '""=ls', at: "start" }],
    ["x =a=b", { kind: "equals", word: "=a=b", at: "start" }],
    ["x a\u0001b", { kind: "special", construct: "control", text: "\u0001" }],
    ["x {titel}", { kind: "unknownPlaceholder", name: "titel" }],
    ["A=b x", { kind: "assignment", text: "A=b" }],
    ['"a=b" x', { kind: "assignment", text: '"a=b"' }],
    ["tools/review x", { kind: "relativeProgram", word: "tools/review" }],
    ["./review x", { kind: "relativeProgram", word: "./review" }],
    ['"bin/x" y', { kind: "relativeProgram", word: "bin/x" }],
    ["-x y", { kind: "programDash", word: "-x" }],
    ["{worktree}/run.sh", { kind: "valueInProgram", name: "worktree" }],
    ["'' x", { kind: "emptyProgram" }],
    ["x 'a", { kind: "unclosed", quote: "'" }],
    ['x "a', { kind: "unclosed", quote: '"' }],
  ])("%s", (line, refusal) => {
    // The first refusal; a pair such as `(` and `)` names both.
    expect(refusals(line)[0]).toEqual(refusal);
  });

  // The fourth verifier's lines, each accepted at e54084d and handed differently by zsh with
  // magic_equal_subst set (`x=a:=ls` is `x=a:/bin/ls` there): 28 from its 5,000-line run and the
  // 5 of its targeted one. Each holds a second unquoted =, so each is refused now.
  it.each([
    "rec  {pr}'a'a=b:=ls",
    "rec \"b\"日'='=日:=ls%",
    "rec ~/x=a: =﻿:=ls",
    'rec .=ls:=ls {pr}"""b"',
    "rec x=a:a:=ls-",
    "rec x=a:a:=ls:-",
    "rec :x=a:=+",
    "rec  @+.,:=ls:=ls",
    "rec lsx=a:+x=a::=ls,",
    "rec --=:=ls",
    "rec  x=a:​'a':=ls",
    "rec ---='a':=ls",
    "rec :=ls:=ls",
    "rec x=a::=ls",
    "rec %=　:x:=ls",
    "rec a=:=ls",
    'rec :=ls:=ls""',
    "rec --x''=:=ls",
    "rec %x=a:=a=b ",
    "rec --a=b:=ls",
    "rec a=b:=ls",
    "rec a=b'a'{title}x=a:=:",
    "rec {pr}﻿--=:=ls",
    "rec ­=:=ls %='a'",
    "rec x=a:=ls\"\"/:=ls''",
    "rec ﻿=:=ls--a'a' ",
    "rec . :=ls=ls:=ls",
    'rec 日a=b"":=ls',
    "rec 　:=ls%:=ls",
    "rec x=a:=ls",
    "rec x=:=ls",
    "rec --opt=a:=ls",
    'rec x="a":=ls',
  ])("refuses %j, which zsh with magic_equal_subst reads differently", (line) => {
    expect(refusals(line).some((refusal) => refusal.kind === "equals")).toBe(true);
  });

  it("refuses both braces of a find -exec {}, once each", () => {
    expect(refusals("find . -exec x {} +")).toEqual([
      { kind: "special", construct: "braces", text: "{" },
      { kind: "special", construct: "braces", text: "}" },
    ]);
  });

  it("refuses more than one line, and more than AGENT_COMMAND_MAX characters", () => {
    expect(refusals("x {prompt}\ny")).toEqual([{ kind: "multiline" }]);
    expect(refusals("x {prompt}\r")).toEqual([{ kind: "multiline" }]);
    const at = `x {prompt} ${"a".repeat(AGENT_COMMAND_MAX - 11)}`;
    expect(at).toHaveLength(AGENT_COMMAND_MAX);
    expect(readCommand(at).kind).toBe("accepted");
    expect(refusals(`${at}a`)).toEqual([{ kind: "tooLong" }]);
  });

  it("names each refusal once, in the order the line holds them", () => {
    expect(refusals("cd {worktree} && x $HOME && y $HOME | z")).toEqual([
      { kind: "special", construct: "and", text: "&&" },
      { kind: "special", construct: "variable", text: "$HOME" },
      { kind: "special", construct: "pipe", text: "|" },
    ]);
  });
});

// The kernel follows each component of the path env is handed, a link before a `..`, so the
// program word is the home and the text joined and nothing else: taking `..` or `.` off as text
// would name another file than the one a terminal starts (`~/lnk/../t` through a link).
describe("programOf", () => {
  it.each(["~/lnk/../t", "~/./t", "~//t", "~/t/"])(
    "hands env %s with only the home put in",
    (word) => {
      const reading = readCommand(`${word} {title}`);
      if (reading.kind !== "accepted") {
        throw new Error(`refused: ${word}`);
      }
      expect(programOf(reading.line, HOME)).toBe(`${HOME}${word.slice(1)}`);
    },
  );
});

describe("refusedAt", () => {
  it("is where the reading first refused the text, not where the line first spells it", () => {
    const line = `review 'a $HOME/x b' "$HOME/y" $HOME`;
    expect(refusedAt(line, "variable", "$HOME")).toBe(line.indexOf('"$HOME/y"') + 1);
    expect(refusedAt("x 'a''b'", "doubledQuote", "''")).toBe(4);
    expect(refusedAt("x 'a'b", "doubledQuote", "''")).toBeNull();
  });
});

describe("variableOf", () => {
  it("is REVIEWER_ and the name upper-cased, for every value", () => {
    expect(Object.fromEntries(COMMAND_VALUES.map((name) => [name, variableOf(name)]))).toEqual({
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
      focus: "REVIEWER_FOCUS",
    });
  });

  it("names no variable fish would split at colons", () => {
    expect(
      COMMAND_VALUES.map((name) => variableOf(name)).filter((name) => name.endsWith("PATH")),
    ).toEqual([]);
  });
});

describe("shellFamily", () => {
  it.each([
    ["/bin/zsh", "zsh"],
    ["/opt/homebrew/bin/bash", "bash"],
    ["/usr/local/bin/fish", "fish"],
    ["/bin/sh", "posix"],
    ["/bin/dash", "posix"],
    ["/bin/ksh", "posix"],
    ["/usr/bin/mksh", "posix"],
    ["/bin/tcsh", "unsupported"],
    ["/bin/csh", "unsupported"],
    ["/opt/homebrew/bin/nu", "unsupported"],
    ["", "unsupported"],
  ] as const)("%s is %s", (path, family) => {
    expect(shellFamily(path)).toBe(family);
  });
});

describe("commandLabel", () => {
  it.each([
    ["api", 91, "api-91"],
    [".github", 4, "github-4"],
    ["123go", 7, "pr-123go-7"],
    ["My.Repo__Name", 3, "my-repo-name-3"],
    ["a".repeat(40), 12_345, `${"a".repeat(26)}-12345`],
    ["1".repeat(40), 7, `pr-${"1".repeat(27)}-7`],
    [`${"x".repeat(29)}-tail`, 7, `${"x".repeat(29)}-7`],
    ["___", 5, "pr-5"],
  ])("%s #%i is %s", (repo, number, label) => {
    const pr = PullRequest.parse({ host: "github.com", owner: "acme", repo, number });
    expect(commandLabel(pr)).toBe(label);
    expect(label.length).toBeLessThanOrEqual(32);
    // herdr's agent-name rule, which the label exists to fit.
    expect(label).toMatch(/^[a-z][a-z0-9_-]{0,31}$/u);
  });
});
