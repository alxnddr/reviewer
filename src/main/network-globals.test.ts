import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

// What `network-globals.ts` promises, run: importing it leaves main with no network global, and
// it is the first thing `index.ts` runs. The import is dynamic so the assertions before it see
// the globals Node gave this worker.

describe("network-globals", () => {
  it("deletes Node's network globals on import", async () => {
    expect(typeof globalThis.fetch).toBe("function");
    const { NETWORK_GLOBALS } = await import("./network-globals");
    for (const name of NETWORK_GLOBALS) {
      expect(name in globalThis, name).toBe(false);
    }
    expect(typeof Reflect.get(globalThis, "fetch")).toBe("undefined");
  });

  it("is the first statement of main's entry", () => {
    const entry = join(__dirname, "index.ts");
    const source = ts.createSourceFile(entry, readFileSync(entry, "utf8"), ts.ScriptTarget.Latest);
    const [first] = source.statements;
    expect(first !== undefined && ts.isImportDeclaration(first)).toBe(true);
    if (first !== undefined && ts.isImportDeclaration(first)) {
      expect(first.importClause).toBeUndefined();
      expect(first.moduleSpecifier.getText(source)).toBe('"./network-globals"');
    }
  });
});
