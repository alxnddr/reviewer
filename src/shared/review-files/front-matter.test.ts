import { describe, expect, it } from "vitest";
import { parseDocument } from "yaml";
import { readFrontMatter } from "./front-matter";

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

function keyLines(count: number, line: (index: number) => string): string {
  return Array.from({ length: count }, (_, index) => line(index)).join("");
}

describe("readFrontMatter", () => {
  it("refuses a key set twice at the second, past a value it refused", () => {
    expect(readFrontMatter("x.md", "a: {b: c}\na: e\n")).toEqual({
      ok: false,
      problems: [
        { file: "x.md", line: 2, column: 4, kind: "valueNotText", key: "a" },
        { file: "x.md", line: 3, column: 1, kind: "duplicateKey", key: "a" },
      ],
    });
  });

  it("reads 60,000 keys in linear time, a duplicate among them", () => {
    // yaml's own `uniqueKeys` check took 7.5 s for 40,000 keys (p3-verify/keys-cause.out.txt).
    const yaml = `${keyLines(60_000, (index) => `k${index}: v\n`)}k5: again\n`;
    const budget = budgetMs(yaml);
    const read = timed(() => readFrontMatter("x.md", yaml));
    expect(read.ms).toBeLessThan(budget);
    expect(read.value).toEqual({
      ok: false,
      problems: [{ file: "x.md", line: 60_002, column: 1, kind: "duplicateKey", key: "k5" }],
    });
  });
});
