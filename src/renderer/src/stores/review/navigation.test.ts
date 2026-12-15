import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const RENDERER_ROOT = join(__dirname, "..", "..");

function sourceFiles(dir: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      found.push(...sourceFiles(path));
    } else if (/\.tsx?$/u.test(entry.name) && !/\.test\.tsx?$/u.test(entry.name)) {
      found.push(path);
    }
  }
  return found;
}

function code(path: string): string {
  return readFileSync(path, "utf8")
    .replaceAll(/\/\*[\s\S]*?\*\//gu, "")
    .replaceAll(/\/\/.*$/gmu, "");
}

function filesMatching(root: string, pattern: RegExp): string[] {
  return sourceFiles(root)
    .filter((path) => pattern.test(code(path)))
    .map((path) => relative(RENDERER_ROOT, path))
    .toSorted();
}

describe("the reader's location", () => {
  it("no store module but slice.ts and the factory names a location field as a key", () => {
    expect(
      filesMatching(join(RENDERER_ROOT, "stores"), /\b(?:surface|activeLayerId|history)\s*:/u),
    ).toEqual(["stores/review/slice-factory.ts", "stores/review/slice.ts"]);
  });

  it("putting the reader on a page by literal happens in slice.ts, the factory and the preview seeds", () => {
    expect(filesMatching(RENDERER_ROOT, /\bsurface:\s*"(?:summary|guide|diff)"/u)).toEqual([
      "dev/preview-pr-scenes.ts",
      "dev/preview-summary-scenes.ts",
      "stores/review/slice-factory.ts",
      "stores/review/slice.ts",
    ]);
  });

  it("only slice.ts mints a Move", () => {
    expect(filesMatching(RENDERER_ROOT, /\bas Move\b/u)).toEqual(["stores/review/slice.ts"]);
  });

  it("every store module that moves the reader does so through the one door", () => {
    for (const file of ["stores/review/walkthrough.ts", "stores/review/progress.ts"]) {
      const source = code(join(RENDERER_ROOT, file));
      expect(source, file).toMatch(/moveSlice\(/u);
      expect(source, file).toMatch(/navigate\(slice, get\(\)\.herePlace\(slice\)/u);
    }
    expect(code(join(RENDERER_ROOT, "stores/review/history.ts"))).toMatch(/travelTo\(/u);
  });
});
