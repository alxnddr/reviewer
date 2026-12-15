import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { argvOf, COMMAND_VALUES, type CommandValueName } from "./agent-command";
import { readCommand } from "./agent-command-read";

vi.setConfig({ testTimeout: 120_000 });

const SHELLS = ["/bin/zsh", "/bin/bash", "/bin/sh", "/bin/dash", "/bin/ksh"].filter((shell) =>
  existsSync(shell),
);
const FISH = spawnSync("/bin/sh", ["-c", "command -v fish"], { encoding: "utf8" }).stdout.trim();

const scratch = realpathSync.native(mkdtempSync(join(tmpdir(), "reviewer-grammar-")));
const HOME = join(scratch, "home");
const WORK = join(scratch, "work");
mkdirSync(join(HOME, "bin"), { recursive: true });
mkdirSync(WORK);
for (const name of ["a", "b", "ab", "rec", "QQtitleQQ1"]) {
  writeFileSync(join(WORK, name), "");
}

const UNIT = "\u001F";
const RECORD = "\u001E";
const POSIX_REC = `rec() { printf '%s' "$#"; printf '\\037%s' "$@"; printf '\\036\\n'; }`;
const FISH_REC = `function rec; printf '%s' (count $argv); printf '\\037%s' $argv; printf '\\036\\n'; end`;
writeFileSync(
  join(HOME, "bin", "rec"),
  `#!/bin/sh\nprintf '%s' "$#"; printf '\\037%s' "$@"; printf '\\036\\n'\n`,
);
chmodSync(join(HOME, "bin", "rec"), 0o755);

afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});

function tokenOf(name: CommandValueName): string {
  return `QQ${name}QQ`;
}

const TOKENS: Record<CommandValueName, string> = {
  worktree: tokenOf("worktree"),
  prompt_file: tokenOf("prompt_file"),
  prompt: tokenOf("prompt"),
  title: tokenOf("title"),
  label: tokenOf("label"),
  pr: tokenOf("pr"),
  base: tokenOf("base"),
  head: tokenOf("head"),
  since: tokenOf("since"),
  history: tokenOf("history"),
  author: tokenOf("author"),
  kind: tokenOf("kind"),
  focus: tokenOf("focus"),
};

function asShellText(line: string): string {
  return COMMAND_VALUES.reduce((text, name) => text.replaceAll(`{${name}}`, TOKENS[name]), line);
}

const PRINTABLE = Array.from({ length: 0x7f - 0x21 }, (_, index) =>
  String.fromCodePoint(0x21 + index),
);
const CHARACTERS = [...PRINTABLE, " ", "\t", "\r", "é", "漢", "🦊", " "];

const POSITIONS = [
  "rec Ca",
  "rec aCb",
  "rec abC",
  "rec C",
  "rec x C",
  "rec CC",
  "rec 'C'",
  "rec 'aCb'",
  'rec "C"',
  'rec "aCb"',
  "rec C{title}",
  "rec {title}C",
  "rec a{title}Cb",
  'rec "C{title}"',
  'rec "{title}C"',
  "rec 'C{title}'",
  "rec '{title}C'",
  "rec --flag=C{title}",
  "rec ''C",
  'rec ""C',
  "rec C''",
  "C rec x",
];

const SYSTEMATIC = CHARACTERS.flatMap((character) =>
  POSITIONS.map((position) => position.replaceAll("C", character)),
);

const PROGRAMS = ["rec", '"rec"', "'rec'", 'r"e"c', "''rec", "rec''", "~/bin/rec"];

function generator(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return state / 2_147_483_648;
  };
}

const SAFE = "abcXYZ019-_.,:/%+@=";
const PIECES: ReadonlyArray<(pick: <T>(items: readonly T[]) => T) => string> = [
  (pick) =>
    Array.from({ length: 1 + Math.floor(pick([0, 1, 2, 3])) }, () => pick([...SAFE])).join(""),
  (pick) => pick(CHARACTERS),
  (pick) => `{${pick(COMMAND_VALUES)}}`,
  (pick) => `'${pick(["", "a b", pick(CHARACTERS), `{${pick(COMMAND_VALUES)}}`, "x\ty"])}'`,
  (pick) => `"${pick(["", "a b", pick(CHARACTERS), `{${pick(COMMAND_VALUES)}}`, "x'y"])}"`,
  (pick) =>
    pick([
      "~",
      "~/x",
      "a~b",
      "=x",
      "x=y",
      "x==y",
      "=ls",
      ":=ls",
      "x=a:=ls",
      "x=:=ls",
      "a=b=c",
      "--opt=a:b",
      "==",
      "--flag={title}",
      "''",
      '""',
      "'a''b'",
      "{a,b}",
      "{titel}",
    ]),
];

function randomLines(count: number): string[] {
  const random = generator(20_261_210);
  const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)] as T;
  return Array.from({ length: count }, () => {
    const words = Array.from({ length: 1 + Math.floor(random() * 4) }, () =>
      Array.from({ length: 1 + Math.floor(random() * 3) }, () => pick(PIECES)(pick)).join(""),
    );
    const blank = pick([" ", " ", "  ", "\t"]);
    return [pick(PROGRAMS), ...words].join(blank);
  });
}

type Case = { line: string; shellText: string; expected: readonly string[] };

function acceptedCases(lines: readonly string[]): Case[] {
  return lines.flatMap((line) => {
    const reading = readCommand(line);
    if (reading.kind !== "accepted") {
      return [];
    }
    const [program, ...rest] = argvOf(reading.line, TOKENS, HOME);
    const runs = program === "rec" || program === join(HOME, "bin", "rec");
    return runs ? [{ line, shellText: asShellText(line), expected: rest }] : [];
  });
}

function runShell(shell: string, script: string): Promise<string> {
  const fish = shell === FISH;
  return new Promise((resolve, reject) => {
    const child = spawn(shell, fish ? ["-i", "-c", script] : ["-i", "-c", script], {
      cwd: WORK,
      env: { HOME, PATH: `${join(HOME, "bin")}:/usr/bin:/bin`, LC_CTYPE: "UTF-8" },
      stdio: ["ignore", "pipe", "ignore"],
    });
    const chunks: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
    child.once("error", reject);
    child.once("close", () => resolve(Buffer.concat(chunks).toString("utf8")));
  });
}

function recordsOf(output: string): string[][] {
  return output
    .split(`${RECORD}\n`)
    .slice(0, -1)
    .map((record) => {
      const [count, ...fields] = record.split(UNIT);
      return Number(count) === 0 ? [] : fields;
    });
}

function scriptOf(shell: string, cases: readonly Case[], options: string): string {
  const preamble = shell === FISH ? FISH_REC : POSIX_REC;
  return [options, preamble, ...cases.map((each) => each.shellText)].join("\n");
}

type Disagreement = { shell: string; line: string; expected: readonly string[]; got: unknown };

async function disagreements(
  shell: string,
  cases: readonly Case[],
  options = "",
): Promise<Disagreement[]> {
  const size = 400;
  const chunks = Array.from({ length: Math.ceil(cases.length / size) }, (_, index) =>
    cases.slice(index * size, (index + 1) * size),
  );
  const found = await Promise.all(
    chunks.map(async (chunk) => {
      const records = recordsOf(await runShell(shell, scriptOf(shell, chunk, options)));
      const agrees =
        records.length === chunk.length &&
        chunk.every(
          (each, index) => JSON.stringify(records[index]) === JSON.stringify(each.expected),
        );
      if (agrees) {
        return [];
      }
      const named: Disagreement[] = [];
      for (const each of chunk) {
        const got = recordsOf(await runShell(shell, scriptOf(shell, [each], options)));
        if (JSON.stringify(got) !== JSON.stringify([each.expected])) {
          named.push({ shell, line: each.line, expected: each.expected, got });
        }
      }
      return named;
    }),
  );
  return found.flat();
}

const CASES = acceptedCases([...SYSTEMATIC, ...randomLines(2500)]);

describe("the program word, as /usr/bin/env reads it", () => {
  it("sets NAME=value as a variable even after --, which is why the program word holds no =", () => {
    const env = spawnSync(
      "/usr/bin/env",
      ["--", "RVW_PROBE=set", "/usr/bin/printenv", "RVW_PROBE"],
      {
        encoding: "utf8",
        env: {},
      },
    );
    expect(env.stdout).toBe("set\n");
  });
});

describe("readCommand against the real shells", () => {
  it("accepts enough lines, in every position class, for the property to say something", () => {
    expect(CASES.length).toBeGreaterThan(900);
    for (const position of POSITIONS.filter((each) => each.startsWith("rec"))) {
      const accepted = CHARACTERS.filter((character) =>
        CASES.some((each) => each.line === position.replaceAll("C", character)),
      );
      expect({ position, accepted: accepted.length > 0 }).toEqual({ position, accepted: true });
    }
  });

  it.each(SHELLS)("%s reads every accepted line as the app does", async (shell) => {
    expect(await disagreements(shell, CASES)).toEqual([]);
  });

  it.skipIf(!SHELLS.includes("/bin/zsh"))(
    "zsh with rc_quotes and magic_equal_subst set reads every accepted line as the app does",
    async () => {
      expect(await disagreements("/bin/zsh", CASES, "setopt rc_quotes magic_equal_subst")).toEqual(
        [],
      );
    },
  );

  it.skipIf(FISH === "")("fish reads every accepted line as the app does", async () => {
    expect(await disagreements(FISH, CASES)).toEqual([]);
  });
});
