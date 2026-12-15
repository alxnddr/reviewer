import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { UNCOVERED_LAYER_ID } from "./lib/coverage";

const RENDERER_ROOT = __dirname;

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

const ID_AS_SELECTOR = /querySelector(?:All)?(?:<[^>]*>)?\(\s*(?:`#\$\{|"#"\s*\+|'#'\s*\+)/u;

describe("id lookups", () => {
  it("the uncovered layer's id is not selector-safe, so it stands for the whole class", () => {
    expect(UNCOVERED_LAYER_ID).toMatch(/[^\w-]/u);
  });

  it("no renderer source splices an id into a querySelector", () => {
    const offenders = sourceFiles(RENDERER_ROOT).filter((path) =>
      ID_AS_SELECTOR.test(readFileSync(path, "utf8")),
    );
    expect(offenders).toEqual([]);
  });
});
