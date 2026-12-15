import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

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
  // Ids are data (reviewer:uncovered); querySelector("#" + id) throws on ":" inside a mount
  // effect and blanks the app.
  it("no renderer source splices an id into a querySelector", () => {
    const offenders = sourceFiles(RENDERER_ROOT).filter((path) =>
      ID_AS_SELECTOR.test(readFileSync(path, "utf8")),
    );
    expect(offenders).toEqual([]);
  });
});
