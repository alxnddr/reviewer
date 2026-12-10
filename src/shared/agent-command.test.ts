import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import {
  AGENT_COMMAND_MAX,
  COMMAND_VALUES,
  commandLabel,
  readCommand,
  refusesSave,
  shellFamily,
  variableOf,
  type CommandProblem,
  type CommandValueName,
  type ShellFamily,
} from "./agent-command";
import { PullRequest } from "./pull-request";

// The table tests hold the scanner to the design's rows (A.4) and to the cases the design left
// open. The last block holds the claim the scanner exists for against real shells, because a table
// of expected strings only says the scanner does what its author believed the shells do: each
// script is run under `zsh`, `bash` and `dash` (and `fish` when one is installed), with every
// `REVIEWER_*` variable set to hostile text, and each value must arrive as exactly one argument,
// byte for byte, with nothing run on the way.
//
// This file may spawn a shell with `-c` because `never-submit.test.ts` reads only non-test files:
// its one walk, `sourceFiles`, skips `*.test.ts`, and every scan goes through it.

// A budget of its own for the real-shell block, set per file as `cli/fixtures.ts`'s
// `SPAWN_SUITE_TIMEOUT_MS` explains: a few hundred short shells take a few seconds alone and far
// longer queued behind a full parallel run, while a hang elsewhere still fails in the default 5s.
vi.setConfig({ testTimeout: 60_000 });

function script(text: string, shell: ShellFamily = "zsh"): string {
  return readCommand(text, shell).script;
}

function problems(text: string, shell: ShellFamily = "zsh"): readonly CommandProblem[] {
  return readCommand(text, shell).problems;
}

describe("readCommand: the design's examples (A.4)", () => {
  it.each([
    [
      "my-review {worktree} {prompt_file} {title}",
      'my-review "$REVIEWER_WORKTREE" "$REVIEWER_PROMPT_FILE" "$REVIEWER_TITLE"',
    ],
    ['my-review "{worktree}"', 'my-review "$REVIEWER_WORKTREE"'],
    [
      'herdr workspace create --cwd {worktree} --label "PR: {title}"',
      'herdr workspace create --cwd "$REVIEWER_WORKTREE" --label "PR: ""$REVIEWER_TITLE"',
    ],
    ["echo '{title}'", 'echo "$REVIEWER_TITLE"'],
    ['claude "$(cat {prompt_file})"', 'claude "$(cat "$REVIEWER_PROMPT_FILE")"'],
    [
      "cd {worktree} && claude --bg {prompt}",
      'cd "$REVIEWER_WORKTREE" && claude --bg "$REVIEWER_PROMPT"',
    ],
    ["jq -n '{\"a\": 1}' && x {label}", 'jq -n \'{"a": 1}\' && x "$REVIEWER_LABEL"'],
    // The design's row read "as typed"; zsh refuses `\{title}` with a parse error, so the `}` is
    // escaped too.
    ["echo ${worktree} \\{title}", "echo ${worktree} \\{title\\}"],
  ])("%s", (line, expected) => {
    expect(script(line)).toBe(expected);
  });

  it("leaves ${worktree} and \\{title} as typed, and says why for the first", () => {
    expect(problems("echo ${worktree} \\{title}")).toEqual([
      { kind: "shellVariable", name: "worktree" },
      { kind: "noPrompt" },
    ]);
  });

  it('refuses a " never closed', () => {
    expect(problems('echo "{title}').filter((problem) => refusesSave(problem))).toEqual([
      { kind: "unclosed", opener: '"' },
    ]);
    expect(problems('echo "{title')).toEqual([
      { kind: "unclosed", opener: '"' },
      { kind: "noPrompt" },
    ]);
  });
});

describe("readCommand: the context table (A.4)", () => {
  it("plain: a backslash escapes the next character, so an escaped { starts no placeholder", () => {
    expect(script("x \\{title} \\\\{title}")).toBe('x \\{title\\} \\\\"$REVIEWER_TITLE"');
    expect(script("x \\{a,b} \\{")).toBe("x \\{a,b} \\{");
  });

  it("plain: a single quote opens a single-quoted string", () => {
    expect(script("x 'a {title} b'")).toBe("x 'a '\"$REVIEWER_TITLE\"' b'");
  });

  it("plain: a double quote opens a double-quoted string", () => {
    expect(script('x "a {title} b"')).toBe('x "a ""$REVIEWER_TITLE"" b"');
  });

  it("plain: a backtick opens a substitution closed by the next one", () => {
    expect(script("x `echo {title}` {label}")).toBe('x `echo "$REVIEWER_TITLE"` "$REVIEWER_LABEL"');
  });

  it("plain: $( opens a substitution closed by its matching ), parentheses counted", () => {
    expect(script("x $(f() (echo 1); f {title}) {label}")).toBe(
      'x $(f() (echo 1); f "$REVIEWER_TITLE") "$REVIEWER_LABEL"',
    );
    expect(problems("x $(f() (echo 1); f {prompt})")).toEqual([]);
  });

  it("plain: a known {name} becomes a quoted reference", () => {
    expect(script("x {head}")).toBe('x "$REVIEWER_HEAD"');
  });

  it("any context: a {name} right after a $ is left as typed", () => {
    expect(script("x ${title} \"${title}\" '${title}'")).toBe("x ${title} \"${title}\" '${title}'");
  });

  it("single: no escapes, so a backslash is a character and the placeholder still a value", () => {
    expect(script("x 'a\\{title}'")).toBe("x 'a\\'\"$REVIEWER_TITLE\"");
  });

  it("double: a backslash and the next character are copied together", () => {
    expect(script('x "a\\"{title}"')).toBe('x "a\\"""$REVIEWER_TITLE"');
  });

  it("double: a backtick or $( inside opens a substitution, as in plain", () => {
    expect(script('x "a `echo {title}` $(echo {label}) b"')).toBe(
      'x "a `echo "$REVIEWER_TITLE"` $(echo "$REVIEWER_LABEL") b"',
    );
  });

  it("any context: braces that are not a known {name} are copied as typed", () => {
    expect(script("x {a,b} {} { title } {TITLE} find -exec {} + '{\"k\": 1}'")).toBe(
      "x {a,b} {} { title } {TITLE} find -exec {} + '{\"k\": 1}'",
    );
  });

  it("tidies a reference against the quote that opens or closes its string", () => {
    expect(script('x "{worktree}"')).toBe('x "$REVIEWER_WORKTREE"');
    expect(script("x '{title}'")).toBe('x "$REVIEWER_TITLE"');
    expect(script('x "{worktree}{title}"')).toBe('x "$REVIEWER_WORKTREE""$REVIEWER_TITLE"');
    expect(script('x "a{title}"')).toBe('x "a""$REVIEWER_TITLE"');
    expect(script('x "{title}b"')).toBe('x "$REVIEWER_TITLE""b"');
  });
});

describe("readCommand: the cases the table did not settle", () => {
  it("$'…' is ANSI-C quoting in zsh and bash: \\' does not close it", () => {
    expect(script("x $'it\\'s {title}'", "zsh")).toBe("x $'it\\'s '\"$REVIEWER_TITLE\"");
    expect(script("x $'{title}' $'a{label}b'", "bash")).toBe(
      "x \"$REVIEWER_TITLE\" $'a'\"$REVIEWER_LABEL\"$'b'",
    );
  });

  it("$'…' ends the reading for a posix shell, where dash reads none and sh may be dash or bash", () => {
    expect(problems("x $'it\\'s {title}'", "posix")).toEqual([
      { kind: "unfollowed", construct: "ansiC", name: "title" },
      { kind: "noPrompt" },
    ]);
    expect(readCommand("x {prompt} $'a'", "posix").problems).toEqual([]);
    expect(readCommand("x {prompt} $'a'", "posix").script).toBe("x \"$REVIEWER_PROMPT\" $'a'");
  });

  it('keeps the quote after a $, because $"…" is a string of its own in bash', () => {
    expect(script('x $"{title}"')).toBe('x $"""$REVIEWER_TITLE"');
  });

  it("a # that starts a word comments out the rest, quotes and placeholders included", () => {
    const reading = readCommand("x {title} # don't {prompt}", "bash");
    expect(reading.script).toBe('x "$REVIEWER_TITLE" # don\'t {prompt}');
    expect(reading.uses).toEqual(new Set(["title"]));
    expect(reading.problems).toEqual([{ kind: "noPrompt" }]);
  });

  it("a # inside a word is a character", () => {
    expect(script("x a#{title}")).toBe('x a#"$REVIEWER_TITLE"');
  });

  it("a placeholder directly against other text stays part of that word", () => {
    expect(script("x pre{title}post {worktree}/sub")).toBe(
      'x pre"$REVIEWER_TITLE"post "$REVIEWER_WORKTREE"/sub',
    );
  });

  it("a backslash before { in double quotes keeps it from starting a placeholder", () => {
    expect(script('x "\\{title}"')).toBe('x "\\{title}"');
  });

  it("nests a double-quoted string inside a substitution inside a double-quoted string", () => {
    expect(script('x "$(printf \'%s\' "a{title}b")"')).toBe(
      'x "$(printf \'%s\' "a""$REVIEWER_TITLE""b")"',
    );
  });

  it("reads backticks inside double quotes as a substitution", () => {
    expect(script('x "`printf %s "{title}"`"')).toBe('x "`printf %s "$REVIEWER_TITLE"`"');
  });

  it("reads ${name} as typed, and stops at any other ${…}", () => {
    expect(script('x ${HOME}{title} "a${1}{label}"')).toBe(
      'x ${HOME}"$REVIEWER_TITLE" "a${1}""$REVIEWER_LABEL"',
    );
    expect(problems('x "${UNSET:-{title}}" {prompt}')).toEqual([
      { kind: "unfollowed", construct: "parameter", name: "title" },
      { kind: "noPrompt" },
    ]);
  });

  it("cuts the line into text and values for the preview, the reader's quotes kept", () => {
    expect(readCommand("go \"{worktree}\" '{title}'x", "zsh").segments).toEqual([
      { kind: "text", text: 'go "' },
      { kind: "value", name: "worktree" },
      { kind: "text", text: "\" '" },
      { kind: "value", name: "title" },
      { kind: "text", text: "'x" },
    ]);
  });

  it("names every value the line uses", () => {
    expect(readCommand("x {prompt_file} {title} {title} ${label} \\{base}", "zsh").uses).toEqual(
      new Set(["prompt_file", "title"]),
    );
  });
});

describe("readCommand: where it stops following the line (the header's invariant)", () => {
  it.each([
    ['x "$(case a in a) printf %s {title};; esac)"', "zsh", "case"],
    ["x $(case a in (a) y {title};; esac)", "bash", "case"],
    ['x "$(printf x # )" {title}', "zsh", "comment"],
    ["x `printf x #` {title}", "posix", "comment"],
    ["x $(( {title} ))", "zsh", "arithmetic"],
    ['x "$((1))"{title}', "bash", "arithmetic"],
    ["((1)) && x {title}", "zsh", "arithmetic"],
    ["x $[1] {title}", "bash", "arithmetic"],
    ["x ${UNSET:-{title}}", "zsh", "parameter"],
    ['x "${#HOME}" {title}', "posix", "parameter"],
    ["x <<EOF {title}", "zsh", "hereDocument"],
    ["x \\<<<{title}", "zsh", "hereDocument"],
    ["x <<< {title}", "posix", "hereString"],
    ["x <<< {title}", "fish", "hereString"],
    ["x $'a' {title}", "posix", "ansiC"],
    ["x $'a' {title}", "fish", "ansiC"],
    ['x "`printf %s \\"{title}\\"`"', "zsh", "backtickEscape"],
    ["x `y \\\\{title}`", "bash", "backtickEscape"],
    ["x `y '`' {title}`", "zsh", "nestedBacktick"],
    ["x `y $(z `w`) {title}`", "bash", "nestedBacktick"],
    ["x 'a\\{title}'", "fish", "fishSingleQuoteEscape"],
  ] as const)("%s (%s) stops at %s", (line, family, construct) => {
    expect(problems(line, family).filter((problem) => refusesSave(problem))).toEqual([
      { kind: "unfollowed", construct, name: "title" },
    ]);
  });

  it("copies the rest of the line as typed, and accepts it when no placeholder is in it", () => {
    const reading = readCommand('x {prompt} "$(case a in a) printf %s y;; esac)"', "zsh");
    expect(reading.problems).toEqual([]);
    expect(reading.script).toBe('x "$REVIEWER_PROMPT" "$(case a in a) printf %s y;; esac)"');
    expect(reading.uses).toEqual(new Set(["prompt"]));
  });

  it("names the first placeholder after the stop, and is never fooled by a ${name}", () => {
    expect(problems("x {prompt} $((1)) ${title} {label} {base}")).toEqual([
      { kind: "unfollowed", construct: "arithmetic", name: "label" },
    ]);
  });

  it("goes on through what it models: a subshell in $( ), and $'…' and <<< in zsh and bash", () => {
    expect(problems("x {prompt} $( (y {title}) ) $'a' <<< {label}", "bash")).toEqual([]);
    expect(problems('x {prompt} "`printf \'%s\' "{title}"`"', "zsh")).toEqual([]);
  });
});

describe("readCommand: a value in a word an expansion reads whole", () => {
  it.each([
    ["x ~{title}", "tilde"],
    ['x ~"{title}"', "tilde"],
    ['X=~{title}; y "$X"', "tilde"],
    ["x =a{title}", "equals"],
    ["x {a,{title}}", "braces"],
    ["x {title}a,b}", "braces"],
    ["x $(y {x}{title})", "braces"],
  ] as const)("%s is refused for %s", (line, expansion) => {
    expect(problems(line).filter((problem) => refusesSave(problem))).toEqual([
      { kind: "sharesWord", expansion, name: "title" },
    ]);
  });

  it("takes a value in a word of its own, after a /, and after an = that does not start the word", () => {
    expect(
      problems("x {prompt} ~/{title} ~ {title} --opt={label} {a,b} {title} '{'{title}"),
    ).toEqual([]);
  });
});

describe("readCommand: program", () => {
  it.each([
    ["review-in-herdr {worktree}", "review-in-herdr"],
    ["A=b cmd {title}", "cmd"],
    ['A=b C={title} D="x y" cmd', "cmd"],
    ["~/bin/x {title}", "~/bin/x"],
    ["/usr/local/bin/x@2:1,a+b%c", "/usr/local/bin/x@2:1,a+b%c"],
    ['"my tool" x', null],
    ["$(which x) {title}", null],
    ["cd {worktree} && x {title}", "x"],
    ['cd "{worktree}"; A=1 x', "x"],
    ["cd && x", "cd"],
    ["x;y", "x"],
    ["x|y", "x"],
    ["{worktree}/run.sh", null],
    ["my\\ tool", null],
    ["  x", "x"],
    ["", null],
    ["# x", null],
    [">out x", null],
  ])("%s starts %s", (line, program) => {
    expect(readCommand(line, "zsh").program).toBe(program);
  });
});

describe("readCommand: problems", () => {
  it("refuses more than one line", () => {
    expect(problems("x {prompt}\ny")).toEqual([{ kind: "multiline" }]);
    expect(problems("x {prompt}\r")).toEqual([{ kind: "multiline" }]);
  });

  it("refuses more than AGENT_COMMAND_MAX characters, and takes exactly that many", () => {
    const at = `x {prompt} ${"a".repeat(AGENT_COMMAND_MAX - 11)}`;
    expect(at).toHaveLength(AGENT_COMMAND_MAX);
    expect(problems(at)).toEqual([]);
    expect(problems(`${at}a`)).toEqual([{ kind: "tooLong" }]);
  });

  it.each([
    ["x '{prompt}", "'"],
    ['x "{prompt}', '"'],
    ["x `{prompt}", "`"],
    ["x $(echo {prompt}", "$("],
    ['x "$(echo {prompt}', "$("],
  ] as const)("refuses %s as an unclosed %s", (line, opener) => {
    expect(problems(line)).toEqual([{ kind: "unclosed", opener }]);
  });

  it("notes a {name} that is not a value, once per name", () => {
    expect(problems("x {worktre} {worktre} {TITLE} {prompt}")).toEqual([
      { kind: "unknownPlaceholder", name: "worktre" },
      { kind: "unknownPlaceholder", name: "TITLE" },
    ]);
  });

  it("notes ${name} for a value's name only", () => {
    expect(problems("x ${title} ${HOME} {prompt}")).toEqual([
      { kind: "shellVariable", name: "title" },
    ]);
  });

  it("notes a line that hands over no prompt, and not one that does by any name", () => {
    expect(problems("x {title}")).toEqual([{ kind: "noPrompt" }]);
    expect(problems("x {prompt}")).toEqual([]);
    expect(problems("x {prompt_file}")).toEqual([]);
    expect(problems('x "$REVIEWER_PROMPT_FILE"')).toEqual([]);
    expect(problems("   ")).toEqual([]);
  });

  it("notes a backslash fish would read as an escape inside single quotes, for fish only", () => {
    expect(problems("x 'a\\\\b' {prompt}", "fish")).toEqual([{ kind: "fishSingleQuoteBackslash" }]);
    expect(problems("x {prompt} 'a\\\\b' 'a\\'b'", "fish")).toEqual([
      { kind: "fishSingleQuoteBackslash" },
    ]);
    expect(problems("x 'a\\nb' {prompt}", "fish")).toEqual([]);
    expect(problems("x 'a\\\\b' {prompt}", "zsh")).toEqual([]);
  });

  it.each([
    [{ kind: "multiline" }, true],
    [{ kind: "tooLong" }, true],
    [{ kind: "unclosed", opener: "$(" }, true],
    [{ kind: "unknownPlaceholder", name: "x" }, false],
    [{ kind: "shellVariable", name: "title" }, false],
    [{ kind: "noPrompt" }, false],
    [{ kind: "fishSingleQuoteBackslash" }, false],
  ] satisfies [CommandProblem, boolean][])("refusesSave(%o) is %s", (problem, refuses) => {
    expect(refusesSave(problem)).toBe(refuses);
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

// --- the real shells ---------------------------------------------------------------------------

type Values = Record<CommandValueName, string>;

/** Text that has broken a command line somewhere: substitutions, separators, quotes, a newline,
 * a leading dash, spaces at both ends, glob and tilde characters, non-ASCII, the empty string, and
 * text that looks like the placeholders and variables themselves. */
const HOSTILE: Values = {
  worktree: "/tmp/with space/$(touch MARK)",
  prompt_file: "`touch MARK`",
  prompt: "; touch MARK\nsecond line\n\n",
  title: "' \" \\ | & < > ( ) ;",
  label: "-n",
  pr: "  two  spaces  ",
  base: "*",
  head: "~",
  since: "",
  history: "naïve 漢字 🦊",
  author: "$REVIEWER_TITLE ${HOME} \\$HOME $((1+1))",
  kind: "{title} %s %n \\n \\0 !! #",
};

/** What the random values are drawn from: every character a shell gives meaning to, and some it
 * does not. */
const HOSTILE_CHARACTERS = [..."$()`'\"\\|&<>;*?~{}[]#!%= \n\t-_aZ0", "é", "漢", "🦊"];

/** Characters a generated line may put around a placeholder in any context: none means anything
 * to a shell at the start, middle or end of a word, so the expected argument is known. */
const PLAIN_CHARACTERS = "abcXYZ019._/:@+,-";

/** The Park–Miller generator's modulus and multiplier: every product stays an exact integer in a
 * double, so the sequence is the same on every run and every machine. */
const MODULUS = 2_147_483_647;
const MULTIPLIER = 48_271;

/** A small seeded generator, so a failure is the same failure on every run. */
function generator(seed: number): () => number {
  let state = seed % MODULUS;
  return () => {
    state = (state * MULTIPLIER) % MODULUS;
    return (state - 1) / (MODULUS - 1);
  };
}

type Random = () => number;

function pick<T>(random: Random, from: readonly T[]): T {
  const item = from[Math.floor(random() * from.length)];
  if (item === undefined) {
    throw new Error("pick from an empty list");
  }
  return item;
}

function randomText(random: Random, from: readonly string[], longest: number): string {
  const length = Math.floor(random() * (longest + 1));
  return Array.from({ length }, () => pick(random, from)).join("");
}

function randomValues(random: Random): Values {
  return {
    worktree: randomText(random, HOSTILE_CHARACTERS, 12),
    prompt_file: randomText(random, HOSTILE_CHARACTERS, 12),
    prompt: randomText(random, HOSTILE_CHARACTERS, 12),
    title: randomText(random, HOSTILE_CHARACTERS, 12),
    label: randomText(random, HOSTILE_CHARACTERS, 12),
    pr: randomText(random, HOSTILE_CHARACTERS, 12),
    base: randomText(random, HOSTILE_CHARACTERS, 12),
    head: randomText(random, HOSTILE_CHARACTERS, 12),
    since: randomText(random, HOSTILE_CHARACTERS, 12),
    history: randomText(random, HOSTILE_CHARACTERS, 12),
    author: randomText(random, HOSTILE_CHARACTERS, 12),
    kind: randomText(random, HOSTILE_CHARACTERS, 12),
  };
}

/** A command substitution's output loses its trailing newlines in every shell. */
function substituted(text: string): string {
  return text.replace(/\n+$/u, "");
}

/** One line for the shells: what the reader writes with `rec` as the program, and the arguments
 * `rec` must receive. `ansiC` lines run only where `$'…'` is read. */
type ShellCase = {
  line: string;
  argv: (values: Values) => string[];
  ansiC?: true;
  /** fish expands `{x}` with no comma to `x`, where the others leave it. */
  notFish?: true;
};

const SHELL_CASES: readonly ShellCase[] = [
  {
    line: "rec {worktree} {prompt_file} {prompt} {title} {label} {pr} {base} {head} {since} {history} {author} {kind}",
    argv: (v) => COMMAND_VALUES.map((name) => v[name]),
  },
  {
    line: "rec \"{worktree}\" '{title}' \"a {label} b\" 'c {base} d'",
    argv: (v) => [v.worktree, v.title, `a ${v.label} b`, `c ${v.base} d`],
  },
  {
    line: "rec pre{title}post {worktree}/sub x{since}y",
    argv: (v) => [`pre${v.title}post`, `${v.worktree}/sub`, `x${v.since}y`],
  },
  {
    line: 'rec "$(printf \'%s\' {title})" "$(printf \'%s\' "a{prompt}b")"',
    argv: (v) => [substituted(v.title), `a${v.prompt}b`],
  },
  {
    line: 'rec "`printf \'%s\' {title}`" "`printf \'%s\' "x{label}"`"',
    argv: (v) => [substituted(v.title), substituted(`x${v.label}`)],
  },
  {
    line: "x=`printf '%s' {prompt}`; rec \"$x\"",
    argv: (v) => [substituted(v.prompt)],
  },
  {
    line: "rec 'it''s {title}' \"say \\\"{label}\\\"\"",
    argv: (v) => [`its ${v.title}`, `say "${v.label}"`],
  },
  { line: "rec {title} # {prompt} don't", argv: (v) => [v.title] },
  { line: "rec a#{title}", argv: (v) => [`a#${v.title}`] },
  {
    line: 'rec \\{title} "\\{title}" "${title}" `printf %s \\{label}`',
    argv: () => ["{title}", "\\{title}", "", "{label}"],
  },
  {
    // Not `{ title }`, which the scan also leaves as typed: zsh refuses a lone `}` in a command.
    line: "rec {} {TITLE} {worktre}",
    argv: () => ["{}", "{TITLE}", "{worktre}"],
    notFish: true,
  },
  {
    line: "rec \"$(printf '%s' \"$(printf '%s' '{title}')\")\"",
    argv: (v) => [substituted(v.title)],
  },
  {
    line: "rec \"{worktree}{title}\" '{label}''{base}'",
    argv: (v) => [`${v.worktree}${v.title}`, `${v.label}${v.base}`],
  },
  { line: 'A={title}; rec "$A" {since}', argv: (v) => [v.title, v.since] },
  { line: "rec 'a\\{title}'", argv: (v) => [`a\\${v.title}`] },
  {
    line: "rec $'it\\'s {title}' $'{label}' $'a\\tb{base}'",
    argv: (v) => [`it's ${v.title}`, v.label, `a\tb${v.base}`],
    ansiC: true,
  },
];

/** A generated word: what the reader writes, and the argument it must become. */
type Word = { text: string; value: (values: Values) => string };

function leaf(random: Random): Word {
  const name = pick(random, COMMAND_VALUES);
  const before = randomText(random, [...PLAIN_CHARACTERS], 2);
  const after = randomText(random, [...PLAIN_CHARACTERS], 2);
  return { text: `${before}{${name}}${after}`, value: (v) => `${before}${v[name]}${after}` };
}

/** What may stand inside a double-quoted string: a placeholder with text, or a substitution. */
function doubleBody(random: Random, depth: number, inBackticks: boolean): Word {
  const choice = depth <= 0 ? 0 : Math.floor(random() * (inBackticks ? 2 : 3));
  if (choice === 1) {
    const inner = word(random, depth - 1, inBackticks);
    return {
      text: `$(printf '%s' ${inner.text})`,
      value: (v) => substituted(inner.value(v)),
    };
  }
  if (choice === 2) {
    const inner = word(random, depth - 1, true);
    return {
      text: `\`printf '%s' ${inner.text}\``,
      value: (v) => substituted(inner.value(v)),
    };
  }
  return leaf(random);
}

/** One shell word, built from placeholders in every quoting context, nested up to `depth`. */
function word(random: Random, depth: number, inBackticks: boolean, ansiC = false): Word {
  const parts = Array.from({ length: 1 + Math.floor(random() * 3) }, (): Word => {
    switch (Math.floor(random() * (ansiC ? 4 : 3))) {
      case 1: {
        const body = doubleBody(random, depth, inBackticks);
        return { text: `"${body.text}"`, value: body.value };
      }
      case 2: {
        const body = leaf(random);
        return { text: `'${body.text}'`, value: body.value };
      }
      case 3: {
        const body = leaf(random);
        return { text: `$'${body.text}'`, value: body.value };
      }
      default: {
        return leaf(random);
      }
    }
  });
  return {
    text: parts.map((part) => part.text).join(""),
    value: (v) => parts.map((part) => part.value(v)).join(""),
  };
}

function generatedCase(random: Random, ansiC: boolean): ShellCase {
  const words = Array.from({ length: 1 + Math.floor(random() * 3) }, () =>
    word(random, 2, false, ansiC),
  );
  return {
    line: `rec ${words.map((each) => each.text).join(" ")}`,
    argv: (v) => words.map((each) => each.value(v)),
  };
}

type RealShell = {
  family: ShellFamily;
  path: string;
  /** Flags that keep the shell from reading any startup file. */
  flags: readonly string[];
  /** Defines `rec`, which writes each argument followed by a NUL. */
  recorder: string;
};

const POSIX_RECORDER = 'rec() { for arg in "$@"; do printf \'%s\\0\' "$arg"; done; }';

function firstExisting(paths: readonly string[]): string | null {
  return paths.find((path) => existsSync(path)) ?? null;
}

/** fish, only when one is already installed: nothing here installs a shell. */
function installedFish(): string | null {
  const found = spawnSync("/bin/sh", ["-c", "command -v fish"], { encoding: "utf8" });
  const path = found.stdout.trim();
  return found.status === 0 && path !== "" ? path : null;
}

const SHELLS: readonly (RealShell & { found: string | null })[] = [
  {
    family: "zsh",
    path: "zsh",
    found: firstExisting(["/bin/zsh", "/usr/bin/zsh"]),
    flags: ["-f"],
    recorder: POSIX_RECORDER,
  },
  {
    family: "bash",
    path: "bash",
    found: firstExisting(["/bin/bash", "/usr/bin/bash"]),
    flags: ["--norc", "--noprofile"],
    recorder: POSIX_RECORDER,
  },
  {
    family: "posix",
    path: "dash",
    found: firstExisting(["/bin/dash", "/usr/bin/dash"]),
    flags: [],
    recorder: POSIX_RECORDER,
  },
  {
    // Written without a fish to run it on: this machine has none, and none is installed for it.
    family: "fish",
    path: "fish",
    found: installedFish(),
    flags: ["--no-config"],
    recorder: "function rec; string join0 -- $argv; end",
  },
];

/** Shell lines fish reads like the others: no backticks (literal in fish), no `${…}`, no
 * assignment statement, no `$'…'`, and no backslash fish would read as an escape inside single
 * quotes, which the reading notes instead (`fishSingleQuoteBackslash`). */
function fishReads(line: string): boolean {
  return (
    !/[`]|\$\{|^[A-Za-z_]+=|\$'/u.test(line) &&
    !readCommand(line, "fish").problems.some(
      (problem) => problem.kind === "fishSingleQuoteBackslash",
    )
  );
}

const scratch = mkdtempSync(join(tmpdir(), "rvw-agent-command-"));
afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});

type ShellRun = { status: number | null; stdout: string; stderr: string; marked: boolean };

function runInShell(shell: RealShell & { found: string }, line: string, values: Values): ShellRun {
  const reading = readCommand(line, shell.family);
  expect(
    reading.problems.filter((problem) => refusesSave(problem)),
    line,
  ).toEqual([]);
  const home = join(scratch, "home");
  const cwd = join(scratch, "cwd");
  mkdirSync(home, { recursive: true });
  mkdirSync(cwd, { recursive: true });
  chmodSync(cwd, 0o700);
  writeFileSync(join(cwd, ".keep"), "");
  const env: Record<string, string> = {
    HOME: home,
    PATH: "/usr/bin:/bin",
    LC_CTYPE: process.platform === "darwin" ? "UTF-8" : "C.UTF-8",
    ...Object.fromEntries(COMMAND_VALUES.map((name) => [variableOf(name), values[name]])),
  };
  const result = spawnSync(
    shell.found,
    [...shell.flags, "-c", `${shell.recorder}\n${reading.script}`],
    { cwd, env, encoding: "utf8", timeout: 10_000 },
  );
  const marker = join(cwd, "MARK");
  const marked = existsSync(marker);
  rmSync(marker, { force: true });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr, marked };
}

function expectArgv(
  shell: RealShell & { found: string },
  testCase: ShellCase,
  values: Values,
): void {
  const run = runInShell(shell, testCase.line, values);
  const context = `${shell.path}: ${testCase.line}\n${readCommand(testCase.line, shell.family).script}\n${run.stderr}`;
  expect(run.marked, context).toBe(false);
  expect(run.status, context).toBe(0);
  expect(run.stdout.split("\0"), context).toEqual([...testCase.argv(values), ""]);
}

function readsAnsiC(family: ShellFamily): boolean {
  return family === "zsh" || family === "bash";
}

function applies(shell: RealShell, testCase: ShellCase): boolean {
  if (testCase.ansiC === true && !readsAnsiC(shell.family)) {
    return false;
  }
  return shell.family !== "fish" || (testCase.notFish !== true && fishReads(testCase.line));
}

const GENERATED_LINES = 60;
const VALUE_ROUNDS = 4;

for (const shell of SHELLS) {
  // The tests are registered whether or not the shell is here, so a missing one is reported as
  // skipped rather than as nothing; `real` is only called inside a test that runs.
  describe.skipIf(shell.found === null)(`readCommand's script under a real ${shell.path}`, () => {
    const real = (): RealShell & { found: string } => {
      if (shell.found === null) {
        throw new Error(`no ${shell.path} on this machine`);
      }
      return { ...shell, found: shell.found };
    };

    it.each(SHELL_CASES.filter((testCase) => applies(shell, testCase)))(
      "hands every hostile value over as one argument: $line",
      (testCase) => {
        expectArgv(real(), testCase, HOSTILE);
        const random = generator(0x5eed);
        for (let round = 0; round < VALUE_ROUNDS; round += 1) {
          expectArgv(real(), testCase, randomValues(random));
        }
      },
    );

    it(`holds for ${GENERATED_LINES} generated lines with random values`, () => {
      const random = generator(0xc0ffee);
      for (let index = 0; index < GENERATED_LINES; index += 1) {
        const testCase = generatedCase(random, readsAnsiC(shell.family));
        if (applies(shell, testCase)) {
          expectArgv(real(), testCase, randomValues(random));
        }
      }
    });
  });
}
