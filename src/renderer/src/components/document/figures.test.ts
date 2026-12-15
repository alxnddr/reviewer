import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const sources = new Map<string, string>(
  readdirSync(__dirname)
    .filter((name) => name.endsWith(".tsx"))
    .map((name): [string, string] => [name, readFileSync(join(__dirname, name), "utf8")]),
);

const RENDER_PROP = /\brender[A-Z]\w*=\{(?<value>[^}\n]*)\}/gu;
const IDENTIFIER = /^[A-Za-z_$][\w$]*$/u;

function filesMatching(pattern: RegExp): string[] {
  return [...sources].filter(([, source]) => pattern.test(source)).map(([name]) => name);
}

describe("document figures", () => {
  it("reads the figures it asserts over", () => {
    expect([...sources.keys()]).toEqual(
      expect.arrayContaining([
        "DiffSlice.tsx",
        "CodeFence.tsx",
        "HeadLines.tsx",
        "Comparison.tsx",
        "FindingSlice.tsx",
      ]),
    );
    expect(sources.get("DiffSlice.tsx")).toContain("<FileDiff");
    expect(sources.get("Comparison.tsx")).toContain("<FileDiff");
    expect(sources.get("CodeFence.tsx")).toContain("<File ");
    expect(sources.get("HeadLines.tsx")).toContain("<FileDiff");
    expect(sources.get("FindingSlice.tsx")).toContain("<SliceLines");
  });

  it("passes every render prop by name", () => {
    const inline = [...sources].flatMap(([name, source]) =>
      [...source.matchAll(RENDER_PROP)]
        .map((match) => match.groups?.["value"] ?? "")
        .filter((value) => !IDENTIFIER.test(value))
        .map(() => name),
    );
    expect(inline).toEqual([]);
  });

  it("never draws outside the worker pool", () => {
    expect(filesMatching(/\bdisableWorkerPool\b/u)).toEqual([]);
  });

  it("holds no state and reads no store", () => {
    expect(filesMatching(/\buse(?:State|Reducer)\b/u)).toEqual([]);
    expect(filesMatching(/\buseReviewStore\b/u)).toEqual([]);
  });
});
