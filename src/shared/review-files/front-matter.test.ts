import { describe, expect, it } from "vitest";
import { parseDocument } from "yaml";
import { readFrontMatter, type FrontMatterText } from "./front-matter";

const PARSE_MULTIPLE = 5;
const SLACK_MS = 250;

type Timed<T> = { value: T; ms: number };

function timed<T>(run: () => T): Timed<T> {
  const start = performance.now();
  const value = run();
  return { value, ms: performance.now() - start };
}

function budgetMs(yaml: string): number {
  const parse = timed(() => parseDocument(yaml, { schema: "failsafe", uniqueKeys: false }));
  return PARSE_MULTIPLE * parse.ms + SLACK_MS;
}

const LABEL: ReadonlySet<string> = new Set(["label"]);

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

const HOSTILE_SIZE_MS = 30_000;
