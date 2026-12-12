import { describe, expect, it } from "vitest";
import { parseDocument } from "yaml";
import { readFrontMatter, type FrontMatterText } from "./front-matter";

// The front-matter reader on hostile sizes. A review folder arrives from an untrusted zip or
// folder, read in the app's main process, so a reader that grows faster than its input freezes
// the window. Each test times one crafted input at a size the quadratic versions needed seconds
// for, against a budget of a few times what `yaml` alone takes to parse the same text, timed just
// before on the same machine and under the same load. A timing test, not a count of operations,
// because the old cost sat inside `yaml` and inside string splits nothing here can count; and a
// budget relative to the parse, not an absolute one, because yaml alone takes 0.4 s for 60,000
// keys under node and a loaded test run multiplies that. The old code took 40 times the parse
// and more at these sizes; the linear one takes under twice.

/** How many parses of the same text a linear read may cost, plus a fixed slack for a pause. */
const PARSE_MULTIPLE = 5;
const SLACK_MS = 250;

type Timed<T> = { value: T; ms: number };

function timed<T>(run: () => T): Timed<T> {
  const start = performance.now();
  const value = run();
  return { value, ms: performance.now() - start };
}

/** The budget for reading `yaml`: `PARSE_MULTIPLE` times what yaml alone takes to parse it. */
function budgetMs(yaml: string): number {
  const parse = timed(() => parseDocument(yaml, { schema: "failsafe", uniqueKeys: false }));
  return PARSE_MULTIPLE * parse.ms + SLACK_MS;
}

const LABEL: ReadonlySet<string> = new Set(["label"]);

/** `k0` up to `k<count - 1>`, the keys `keyLines` writes. */
function numberedKeys(count: number): ReadonlySet<string> {
  return new Set(Array.from({ length: count }, (_, index) => `k${index}`));
}

function keyLines(count: number, line: (index: number) => string): string {
  return Array.from({ length: count }, (_, index) => line(index)).join("");
}

describe("readFrontMatter", () => {
  it("refuses a key set twice at the second, past a value it refused", () => {
    expect(readFrontMatter("x.md", "a: {b: c}\na: e\n", new Set(["a"]))).toEqual({
      ok: false,
      problems: [
        { file: "x.md", line: 2, column: 4, kind: "valueNotText", key: "a" },
        { file: "x.md", line: 3, column: 1, kind: "duplicateKey", key: "a" },
      ],
    });
  });

  it("refuses a document marker opening front matter, or the directive that needs one", () => {
    expect(readFrontMatter("x.md", "--- \nlabel: A\n", LABEL)).toEqual({
      ok: false,
      problems: [{ file: "x.md", line: 2, column: 1, kind: "frontMatterDocument" }],
    });
    expect(readFrontMatter("x.md", "%YAML 1.1\n---\nlabel: A\n", LABEL)).toEqual({
      ok: false,
      problems: [{ file: "x.md", line: 3, column: 1, kind: "frontMatterDocument" }],
    });
  });

  it(
    "reads 60,000 keys in linear time, a duplicate among them",
    () => {
      // yaml's own `uniqueKeys` check took 7.5 s for 40,000 keys (p3-verify/keys-cause.out.txt).
      const yaml = `${keyLines(60_000, (index) => `k${index}: v\n`)}k5: again\n`;
      const budget = budgetMs(yaml);
      const read = timed(() => readFrontMatter("x.md", yaml, numberedKeys(60_000)));
      expect(read.ms).toBeLessThan(budget);
      expect(read.value).toEqual({
        ok: false,
        problems: [{ file: "x.md", line: 60_002, column: 1, kind: "duplicateKey", key: "k5" }],
      });
    },
    HOSTILE_SIZE_MS,
  );

  it(
    "locates 20,000 literal blocks in linear time",
    () => {
      // Splitting the whole front matter once per block took 15.5 s here (p3-verify/block-keys.out.txt).
      const yaml = `${keyLines(20_000, (index) => `k${index}: |\n  v\n`)}`;
      const budget = budgetMs(yaml);
      const read = timed(() => readFrontMatter("x.md", yaml, numberedKeys(20_000)));
      expect(read.ms).toBeLessThan(budget);
      expect(read.value.ok && read.value.entries.get("k19999")).toEqual({
        key: "k19999",
        at: { line: 40_000, column: 1 },
        value: {
          kind: "text",
          value: "v\n",
          lines: [
            { line: 40_001, column: 3 },
            { line: 40_002, column: 1 },
          ],
        },
      });
    },
    HOSTILE_SIZE_MS,
  );

  it(
    "walks a flow sequence of 150,000 items without running out of stack",
    () => {
      // Pushed as one spread, the items were that many arguments to one call, and the read threw a
      // RangeError from 125,000 items up (measured under vitest on node 22 at 61d9893).
      const count = 150_000;
      const read = readFrontMatter(
        "x.md",
        `ranges: [${Array.from({ length: count }, () => "a").join(",")}]\n`,
        new Set(["ranges"]),
      );
      const ranges = read.ok ? read.entries.get("ranges")?.value : undefined;
      expect(ranges?.kind === "list" ? ranges.items.length : null).toBe(count);
    },
    HOSTILE_SIZE_MS,
  );

  it("hands back a key it does not know by name and place, whatever its value", () => {
    const yaml = "label: A\nzzz: [x: 1]\nyyy:\n  deep: {a: [b]}\n";
    expect(readFrontMatter("x.md", yaml, LABEL)).toEqual({
      ok: true,
      entries: new Map([
        ["label", { key: "label", at: { line: 2, column: 1 }, value: textAt("A", 2, 8) }],
      ]),
      unknownKeys: [
        { key: "zzz", at: { line: 3, column: 1 } },
        { key: "yyy", at: { line: 4, column: 1 } },
      ],
    });
  });

  it("still holds an unknown key's value to the document's rules", () => {
    expect(readFrontMatter("x.md", "zzz: [a, &x b]\n", LABEL)).toEqual({
      ok: false,
      problems: [{ file: "x.md", line: 2, column: 13, kind: "frontMatterAlias" }],
    });
  });
});

function textAt(value: string, line: number, column: number): FrontMatterText {
  return { kind: "text", value, lines: [{ line, column }] };
}

/** The vitest timeout for each hostile-size test, a backstop and not the check: the budgets above are
 * relative to the parse. Each read takes about a second alone, and inside the full suite, sharing
 * the machine with the spawning suites, the 60,000-key read took 4,956 ms at fe48e17 and 9,645 ms
 * once, past vitest's default 5 s. */
const HOSTILE_SIZE_MS = 30_000;
