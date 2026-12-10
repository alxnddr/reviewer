import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import {
  COMMAND_VALUES,
  readCommand,
  refusesSave,
  shellFamily,
  variableOf,
  type CommandValueName,
} from "./agent-command";

// The scanner's one promise, held against the real shells as a property: for every line
// `readCommand` accepts, each value reaches the command it was written for as exactly its bytes,
// and nothing in a value runs. `agent-command.test.ts` holds the scanner to expected strings and
// a family of lines whose arguments it can predict; this file holds the claim for lines whose
// arguments nobody predicts, which is the only way to find the constructs the scanner reads
// differently from a shell (a `case` pattern's `)` inside `$(…)` was one).
//
// **The oracle is the shell itself.** Each line is run once with every value a plain token
// (`QQtitleQQ`: letters, which no shell context treats as anything but themselves) and then once
// per hostile value set. What the hostile run records must be the plain run's record with each
// token replaced by its value, byte for byte, the exit status must match, and no `MARK` file may
// appear. A value split into two arguments, globbed, tilde-expanded, run as a command or read as
// a redirection makes one of the three differ. A line a shell cannot parse fails both runs alike
// and tells nothing; the `MUST_RUN` lines make sure the property is not met by lines that never
// ran.
//
// **What a line may do.** `rec` records its arguments wherever it stands, inside a substitution
// as well as at the top, so a value is checked at the command it reaches. A line never hands a
// value to something that evaluates text (`eval`, `sh -c`, arithmetic, `[[ … -eq … ]]`): that is
// the reader's line doing what it says, which the scanner's header names as its limit. Nor does it
// let a substitution's output be split unquoted, which is the reader's line too.
//
// Each shell runs with `-i`, as the runner's `-ilc` does, and with no startup file read: `-l`
// changes only which files are read, and a file of the developer's could change the grammar under
// test. It may spawn shells with `-c` because `never-submit.test.ts` reads only non-test files.

// Several thousand short shells, run side by side: a few seconds alone, and far longer queued
// behind a full parallel run; a hang elsewhere still fails in the default 5s.
vi.setConfig({ testTimeout: 300_000 });

type Values = Record<CommandValueName, string>;

/** Text that has broken a command line somewhere, one hostile idea or a few per value, none
 * ending in a line feed (a substitution drops trailing ones in every shell, which is the shell's
 * rule and not a value reaching its command changed). Twelve, one per placeholder, so the
 * rotation below gives every placeholder every value. */
const HOSTILE_VALUES: readonly string[] = [
  "/*  two  words",
  "; touch MARK & touch MARK | touch MARK",
  "$(touch MARK) `touch MARK`",
  "' \" '\"",
  "line\nnext\n\nlast",
  "-n",
  "~ ~root {a,b} !! !$ !",
  "< /dev/null > MARK",
  "a[$(touch MARK)]",
  "*",
  "\\ \\n \\' \\\\ $HOME ${HOME} %s",
  "",
];

/** Every value, each from `valueOf`: one literal, so the compiler holds every name. */
function valuesBy(valueOf: (name: CommandValueName) => string): Values {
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
  };
}

/** Round `round`: the placeholder at index `i` of `COMMAND_VALUES` holds value `i + round`. */
function hostileRound(round: number): Values {
  return valuesBy(
    (name) => HOSTILE_VALUES[(COMMAND_VALUES.indexOf(name) + round) % HOSTILE_VALUES.length] ?? "",
  );
}

function tokenOf(name: CommandValueName): string {
  return `QQ${name}QQ`;
}

const TOKENS = valuesBy(tokenOf);

/** The plain run's record with each token replaced by its value. */
function expectedRecord(plain: string, values: Values): string {
  return COMMAND_VALUES.reduce(
    (record, name) => record.split(tokenOf(name)).join(values[name]),
    plain,
  );
}

// --- the lines -----------------------------------------------------------------------------------

/** Lines by construct: placeholders inside, around and after each. `rec` is the program. */
const WRITTEN: readonly string[] = [
  // plain, single and double quotes
  "rec {title}",
  "rec x{title}y {base}/z",
  "rec '{title}'",
  "rec 'a {title} b'",
  "rec 'a'{title}'b'",
  "rec ''{title}''",
  "rec 'it''s {title}'",
  'rec "{title}"',
  'rec "a {title} b"',
  'rec "a"{title}"b"',
  'rec ""{title}""',
  'rec "\\"{title}\\""',
  'rec "a\\$b{title}"',
  "rec \"a'{title}'b\"",
  "rec 'a\"{title}\"b'",
  "rec '{title}'\"{base}\"{title}",
  "rec {title}{base}",
  "rec \"{title}\"'{base}'",
  // $'…' and $"…"
  "rec $'{title}'",
  "rec $'x{title}y'",
  "rec $'a\\'{title}\\''",
  "rec $'\\'{title}'",
  "rec $'\\\\'{title}",
  "rec $'\\x41{title}'",
  "rec $'\\c{title}'",
  "rec \"$'{title}'\"",
  'rec "$\'"{title}',
  'rec $"{title}"',
  'rec $"x"{title}',
  // backslashes
  "rec \\{title}",
  "rec \\\\{title}",
  "rec \\\\\\{title}",
  'rec "\\\\{title}"',
  'rec "\\{title}"',
  "rec '\\'{title}",
  "rec \\'{title}\\'",
  'rec \\"{title}\\"',
  // backticks
  'rec "`printf %s {title}`"',
  "rec \"`printf '%s' {title}`\"",
  'rec "`printf \'%s\' "{title}"`"',
  'rec "`printf %s \\"{title}\\"`"',
  "rec \"`printf '%s' '{title}'`\"",
  'rec "`printf %s \\\\{title}`"',
  "rec `rec {title}`",
  "rec `rec '{title}' \"{base}\"`",
  "rec `rec \\{title}`",
  "rec `rec \\\\{title}`",
  'rec "`printf \'%s\' "\\`"` {title}"',
  "x=`printf '%s' {title}`; rec \"$x\"",
  // $( ) nested
  'rec "$(printf %s {title})"',
  'rec "$(printf \'%s\' "{title}")"',
  "rec \"$(printf '%s' '{title}')\"",
  'rec "$(printf %s "$(printf %s {title})")"',
  "rec \"$(printf '%s' \"$(printf '%s' '{title}')\")\"",
  'rec "$( (printf %s {title}) )"',
  "rec \"$(printf %s ')' {title})\"",
  'rec "$(printf %s \\) {title})"',
  'rec $( printf %s "(" >/dev/null ) {title}',
  "rec $(rec {title})",
  'rec "$(rec "{title}")" {base}',
  'rec "$(printf %s "\\"{title}\\"")"',
  // case, in and out of substitutions
  'rec "$(case a in a) printf %s {title};; esac)"',
  'rec "$(case a in (a) printf %s {title};; esac)"',
  "rec \"$(case a in a) printf '<%s>' {title};; esac)\"",
  'rec "$(case a in a) printf x;; esac)" {title}',
  "rec $(case a in a) rec {title};; esac)",
  'rec {title} "$(case a in a) printf x;; esac)"',
  "case {title} in *) rec {base};; esac",
  "case a in a) rec {title};; esac",
  "case a in (a) rec {title};; esac",
  'case "{title}" in x) rec no;; *) rec {base};; esac',
  // here-strings and here-documents
  'rec "$(cat <<< {title})"',
  'rec "$(cat <<< "x{title}y")"',
  "rec {title} <<< {base}",
  "rec {title} <<EOF",
  "rec {title} <<'EOF'",
  "cat <<EOF {title}",
  "rec <<EOF {title}",
  "rec \\<<<{title}",
  // ${…}
  'rec "${UNSET:-{title}}"',
  "rec ${UNSET:-{title}}",
  "rec \"${UNSET:-'{title}'}\"",
  'rec "${UNSET:-"{title}"}"',
  'rec "${UNSET#{title}}"',
  "rec ${HOME}{title}",
  'rec "${HOME}" {title}',
  'rec "a${HOME}{title}"',
  'rec "${#HOME}" {title}',
  'rec {title} "${UNSET:-x}"',
  "rec ${title}",
  // arithmetic
  "rec $((1+1)) {title}",
  "rec {title} $((1+1))",
  'rec "$((1))"{title}',
  "rec $(( {pr} ))",
  "((1)) && rec {title}",
  "rec $[1+1] {title}",
  "rec {title} $[1+1]",
  "[ 1 -eq 1 ] && rec {title}",
  // comments
  "rec {title} # {base} 'x",
  "rec a#{title}",
  'rec "#{title}" #{title}',
  'rec "$(printf %s {title} # )"',
  'rec "$(printf %s x # )" {title}',
  "rec `printf %s x #` {title}",
  // assignments, subshells, braces, pipelines, lists
  'X={title}; rec "$X"',
  'X="a{title}b" Y=\'{base}\'; rec "$X$Y"',
  'export X={title}; rec "$X"',
  "X={title} rec {base}",
  "(rec {title})",
  '( rec "{title}" ) | cat',
  "{ rec {title}; }",
  "rec {a,{title}} {title},x",
  "rec {title} | cat",
  "printf %s {title} | rec {base}",
  "rec {title} && rec {base} || rec x",
  "f() { rec {title}; }; f",
  'for v in {title} {base}; do rec "$v"; done',
  "[ {title} = x ] || rec {base}",
  "! rec {title}",
  // tilde, history, equals, process substitution
  "rec ~{title} ~/{title} x=~{title}",
  'rec !{title} "!{title}"',
  "rec ={title}",
  'rec "$(cat <(printf %s {title}))"',
  // a placeholder after a $, and zsh's parameter flags
  "rec $'{title}'",
  'rec $"{title}"',
  "rec $={title} $^{title} $#{title} $+{title} $~{title}",
  // a word an expansion reads whole
  "rec ~/{title} ~/a/{title}",
  "rec ~{title}",
  'rec ~"{title}"',
  'X=~{title}; rec "$X"',
  "rec x~{title} a:~{title}",
  "rec =a{title} x={title} --opt={title}",
  "rec {title}a,b} {title},b}",
  "rec {x}{title} {a,b}{title}",
];

/** Lines that must be accepted and run, in the families named, so the property is not met by a
 * scanner that refuses everything or by lines that never ran. */
const MUST_RUN: readonly (readonly [line: string, families: readonly string[]])[] = [
  ["rec {title}", ["zsh", "bash", "posix", "fish"]],
  ["rec \"PR: {title}\" '{base}'", ["zsh", "bash", "posix", "fish"]],
  ['rec "$(printf %s {title})"', ["zsh", "bash", "posix", "fish"]],
  ['rec "`printf %s {title}`"', ["zsh", "bash", "posix"]],
  ['X={title}; rec "$X"', ["zsh", "bash", "posix"]],
  ["case {title} in *) rec {base};; esac", ["zsh", "bash", "posix"]],
  ['rec {title} "${HOME}"', ["zsh", "bash", "posix"]],
  ["rec $'{title}'", ["zsh", "bash"]],
  ['rec "$(cat <<< {title})"', ["zsh", "bash"]],
];

/** Lines that must be refused, in every family. */
const MUST_REFUSE: readonly string[] = [
  'rec "$(case a in a) printf %s {title};; esac)"',
  'rec "${UNSET:-{title}}"',
  "rec $(( {pr} ))",
  'rec "$(printf %s x # )" {title}',
  "rec <<EOF {title}",
];

/** The Park–Miller generator: every product stays an exact integer in a double. */
const MODULUS = 2_147_483_647;
const MULTIPLIER = 48_271;

type Random = () => number;

function generator(seed: number): Random {
  let state = seed % MODULUS;
  return () => {
    state = (state * MULTIPLIER) % MODULUS;
    return (state - 1) / (MODULUS - 1);
  };
}

function pick<T>(random: Random, from: readonly T[]): T {
  const item = from[Math.floor(random() * from.length)];
  if (item === undefined) {
    throw new Error("pick from an empty list");
  }
  return item;
}

/** Text that means nothing to a shell in any context, around a placeholder or alone. */
const PLAIN = ["", "a", "x/", ".z", "-", "1"];

function leaf(random: Random): string {
  return `${pick(random, PLAIN)}{${pick(random, COMMAND_VALUES)}}${pick(random, PLAIN)}`;
}

/** One word of a generated line: placeholders in every quoting context and around every
 * construct the scanner reads or refuses, nested up to `depth`. */
function generatedWord(random: Random, depth: number): string {
  const parts = Array.from({ length: 1 + Math.floor(random() * 3) }, () => {
    const inner = (): string => (depth <= 0 ? leaf(random) : generatedWord(random, depth - 1));
    const forms: readonly (() => string)[] = [
      () => leaf(random),
      () => `'${leaf(random)}'`,
      () => `'a"$\\${leaf(random)}'`,
      () => `"${leaf(random)}"`,
      () => `"a'${leaf(random)}"`,
      () => `$'${leaf(random)}'`,
      () => `$'\\'${leaf(random)}'`,
      () => `\\{${pick(random, COMMAND_VALUES)}}`,
      () => `\\\\${leaf(random)}`,
      () => `"$(printf %s ${inner()})"`,
      () => `"$(printf '%s' "${leaf(random)}")"`,
      () => `"\`printf %s ${leaf(random)}\`"`,
      () => `"\`printf '%s' "${leaf(random)}"\`"`,
      () => `"$(case a in a) printf %s ${inner()};; esac)"`,
      () => `"\${UNSET:-${inner()}}"`,
      () => `\${HOME}${leaf(random)}`,
      () => `"$((1))"${leaf(random)}`,
      () => `"$(cat <<< ${inner()})"`,
      () => `"$(printf %s ${leaf(random)} # )"`,
      () => `$(rec ${inner()})`,
      () => `{a,${leaf(random)}}`,
      () => `~${leaf(random)}`,
    ];
    return pick(random, forms)();
  });
  return parts.join("");
}

function generatedStatement(random: Random): string {
  const word = (): string => generatedWord(random, 2);
  const forms: readonly (() => string)[] = [
    () => `rec ${word()} ${word()}`,
    () => `rec ${word()}`,
    () => `X=${word()}; rec "$X"`,
    () => `(rec ${word()})`,
    () => `{ rec ${word()}; }`,
    () => `case ${word()} in *) rec ${word()};; esac`,
    () => `rec ${word()} # ${word()}`,
    () => `rec ${word()} <<< ${word()}`,
    () => `((1)) && rec ${word()}`,
    () => `for v in ${word()} ${word()}; do rec "$v"; done`,
    // A placeholder on one side of a pipeline only: two sides that record would write the record
    // at once, in either order.
    () => `rec ${word()} | cat`,
    () => `: | rec ${word()}`,
  ];
  return pick(random, forms)();
}

function generatedLine(random: Random): string {
  const first = generatedStatement(random);
  return random() < 0.3 ? `${first}; ${generatedStatement(random)}` : first;
}

const GENERATED_COUNT = 300;
const GENERATED: readonly string[] = (() => {
  const random = generator(0x5eed_1e55);
  return Array.from({ length: GENERATED_COUNT }, () => generatedLine(random));
})();

// --- the shells ----------------------------------------------------------------------------------

type RealShell = {
  path: string;
  flags: readonly string[];
  /** Defines `rec`, which appends each argument and a NUL to `$RVW_TEST_RECORD`, then `\1` and a
   * NUL to end the call. */
  recorder: string;
};

const POSIX_RECORDER =
  'rec() { for arg in "$@"; do printf \'%s\\0\' "$arg"; done >> "$RVW_TEST_RECORD"; printf \'\\1\\0\' >> "$RVW_TEST_RECORD"; }';

/** fish, only when one is already installed: nothing here installs a shell. */
function installedFish(): string | null {
  const candidates = ["/opt/homebrew/bin/fish", "/usr/local/bin/fish", "/usr/bin/fish"];
  return candidates.find((path) => existsSync(path)) ?? null;
}

const FISH = installedFish();

const SHELLS: readonly (RealShell & { found: boolean })[] = [
  { path: "/bin/zsh", flags: ["-f", "-i"], recorder: POSIX_RECORDER },
  { path: "/bin/bash", flags: ["--norc", "--noprofile", "-i"], recorder: POSIX_RECORDER },
  { path: "/bin/sh", flags: ["-i"], recorder: POSIX_RECORDER },
  { path: "/bin/dash", flags: ["-i"], recorder: POSIX_RECORDER },
  { path: "/bin/ksh", flags: ["-i"], recorder: POSIX_RECORDER },
  {
    // Written without a fish to run it on: this machine has none, and none is installed for it.
    path: FISH ?? "fish",
    flags: ["--no-config", "-i"],
    recorder:
      "function rec; string join0 -- $argv >> $RVW_TEST_RECORD; printf '\\1\\0' >> $RVW_TEST_RECORD; end",
  },
].map((shell) => ({ ...shell, found: existsSync(shell.path) }));

const scratch = mkdtempSync(join(tmpdir(), "rvw-agent-command-shells-"));
afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});

type Outcome = { status: number | null; record: string; marked: boolean };

/** Runs `script` under `shell` with `values`, in a directory of its own. */
function runOnce(shell: RealShell, script: string, values: Values, slot: string): Promise<Outcome> {
  rmSync(slot, { recursive: true, force: true });
  mkdirSync(slot, { recursive: true });
  const record = join(slot, "record");
  writeFileSync(record, "");
  const env: Record<string, string> = {
    HOME: slot,
    PATH: "/usr/bin:/bin",
    LC_CTYPE: process.platform === "darwin" ? "UTF-8" : "C.UTF-8",
    RVW_TEST_RECORD: record,
    ...Object.fromEntries(COMMAND_VALUES.map((name) => [variableOf(name), values[name]])),
  };
  return new Promise((resolve) => {
    const child = spawn(shell.path, [...shell.flags, "-c", `${shell.recorder}\n${script}`], {
      cwd: slot,
      env,
      stdio: ["ignore", "ignore", "ignore"],
      timeout: 20_000,
    });
    child.once("close", (status) => {
      resolve({
        status,
        record: readFileSync(record, "utf8"),
        marked: existsSync(join(slot, "MARK")),
      });
    });
  });
}

type Finding = { line: string; script: string; round: number; problem: string };
type LineResult = { line: string; refused: boolean; ran: boolean; findings: Finding[] };

/** How a hostile run differs from what the plain run predicts, or null when it does not. */
function differenceOf(plain: Outcome, hostile: Outcome, expected: string): string | null {
  if (hostile.marked) {
    return "a value ran (MARK was made)";
  }
  if (hostile.record !== expected) {
    return `recorded ${JSON.stringify(hostile.record)}, expected ${JSON.stringify(expected)}`;
  }
  if (hostile.status !== plain.status) {
    return `exit ${hostile.status}, the plain run's ${plain.status}`;
  }
  return null;
}

/** Every run of one line: the plain one, then each hostile round against it. */
async function checkLine(shell: RealShell, line: string, slot: string): Promise<LineResult> {
  const reading = readCommand(line, shellFamily(shell.path));
  if (reading.problems.some(refusesSave)) {
    return { line, refused: true, ran: false, findings: [] };
  }
  const plain = await runOnce(shell, reading.script, TOKENS, slot);
  const findings: Finding[] = [];
  for (let round = 0; round < HOSTILE_VALUES.length; round += 1) {
    const values = hostileRound(round);
    const hostile = await runOnce(shell, reading.script, values, slot);
    const expected = expectedRecord(plain.record, values);
    const problem = differenceOf(plain, hostile, expected);
    if (problem !== null) {
      findings.push({ line, script: reading.script, round, problem });
    }
  }
  return { line, refused: false, ran: plain.record !== "", findings };
}

/** Runs `work` over `items` with at most `limit` at once, in order of the results. */
async function eachLimited<T, R>(
  items: readonly T[],
  limit: number,
  work: (item: T, slot: number) => Promise<R>,
): Promise<R[]> {
  const results: R[] = Array.from({ length: items.length });
  let next = 0;
  const lane = async (slot: number): Promise<void> => {
    while (next < items.length) {
      const index = next;
      next += 1;
      const item = items[index];
      if (item !== undefined) {
        results[index] = await work(item, slot);
      }
    }
  };
  await Promise.all(Array.from({ length: limit }, (_, slot) => lane(slot)));
  return results;
}

const LANES = Math.max(2, availableParallelism());

describe("readCommand under the real shells, as a property", () => {
  it("refuses the lines whose placeholders sit where it cannot follow the shell", () => {
    for (const family of ["zsh", "bash", "posix", "fish"] as const) {
      for (const line of MUST_REFUSE) {
        expect(readCommand(line, family).problems.some(refusesSave), `${family}: ${line}`).toBe(
          true,
        );
      }
    }
  });

  for (const shell of SHELLS) {
    describe.skipIf(!shell.found)(shell.path, () => {
      it(`hands each value over as itself, for ${WRITTEN.length} written and ${GENERATED_COUNT} generated lines × ${HOSTILE_VALUES.length} hostile rounds`, async () => {
        const family = shellFamily(shell.path);
        const lines = [...new Set([...WRITTEN, ...GENERATED, ...MUST_RUN.map(([line]) => line)])];
        const results = await eachLimited(lines, LANES, (line, slot) =>
          checkLine(shell, line, join(scratch, `${shell.path.replaceAll("/", "_")}-${slot}`)),
        );
        const findings = results.flatMap((result) => result.findings);
        const ran = results.filter((result) => result.ran).length;
        const refused = results.filter((result) => result.refused).length;
        const generatedRan = results.filter(
          (result) => result.ran && GENERATED.includes(result.line),
        ).length;
        const silent = results.filter((result) => !result.refused && !result.ran).length;
        // The size of what was held, for whoever reads the run: deterministic for one set of
        // shells, and different on another machine's.
        console.log(
          `${shell.path}: ${lines.length} lines, ${refused} refused, ${ran} ran (${generatedRan} of them generated), ${silent} accepted that the shell did not run; ${findings.length} findings`,
        );
        for (const [line, families] of MUST_RUN) {
          if (families.includes(family)) {
            const result = results.find((each) => each.line === line);
            expect(result?.ran, `${shell.path} must run: ${line}`).toBe(true);
          }
        }
        expect(findings).toEqual([]);
      });
    });
  }
});
