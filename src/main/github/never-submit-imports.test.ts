import { existsSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";
import { COMPILE_CONTROL, compileErrorsOf } from "../../../test-support/source-scan/compile";
import { ghShapesIn } from "../../../test-support/source-scan/gh";
import {
  ALLOWED_BUILTINS,
  ALLOWED_PACKAGES,
  importShapesIn,
  TEST_SUPPORT_FILES,
} from "../../../test-support/source-scan/imports";
import {
  moduleReferencesIn,
  resolveSpecifier,
  runtimeImportsOf,
  sourceFiles,
} from "../../../test-support/source-scan/modules";
import {
  GITHUB_DIR,
  INDEX_FILE,
  IN_GITHUB,
  ROOT,
  SCANNED,
  SRC,
} from "../../../test-support/source-scan/paths";
import { requestShapesIn } from "../../../test-support/source-scan/requests";
import { restrictedImportsIn, SPAWNING_FILES } from "../../../test-support/source-scan/spawns";

vi.setConfig({ testTimeout: 60_000 });

const PLANT_O_ENGINE = `import { createProcessRunner } from "../git/process-runner";
export const run = (ghPath: string) => createProcessRunner(ghPath).run({ cwd: "/", args: ["api"] });`;
const PLANT_P = 'const cp = await import(["node:child", "process"].join("_"));';
const plantQ = (specifier: string): string => `import { createProcessRunner } from "${specifier}";
export function plantQ(gh: string, query: string): unknown {
  return createProcessRunner(gh).run({ cwd: "/" }, ["api", "graphql", "-f", \`query=\${query}\`]);
}`;

describe("never submit: what could run another program is imported only where allowed", () => {
  const at = (name: string): string => join(GITHUB_DIR, `${name}.ts`);

  it("refuses the git engine imported anywhere but the git runner", () => {
    expect(restrictedImportsIn(PLANT_O_ENGINE, at("plant-o"))).toEqual([
      "src/main/git/process-runner.ts: createProcessRunner",
    ]);
    expect(
      restrictedImportsIn(
        'import * as engine from "./process-runner";',
        join(ROOT, "src/main/git/ops.ts"),
      ),
    ).toEqual(["src/main/git/process-runner.ts: *"]);
    expect(
      restrictedImportsIn('import { createGh, createReaderGh } from "./github/gh/gh";', INDEX_FILE),
    ).toEqual(["src/main/github/gh/gh.ts: createGh"]);
    expect(
      restrictedImportsIn('export { resolveShellEnv } from "./gh/shell-env";', IN_GITHUB),
    ).toEqual(["src/main/github/gh/shell-env.ts: resolveShellEnv"]);
    expect(restrictedImportsIn('import type { GhRun } from "./gh/gh";', IN_GITHUB)).toEqual([]);
    expect(
      restrictedImportsIn(
        'import { createProcessRunner } from "./process-runner";',
        join(ROOT, "src/main/git/runner.ts"),
      ),
    ).toEqual([]);
  });

  it("resolves every spelling of the engine to the engine, or refuses it", () => {
    for (const specifier of [
      "../git/process-runner.js",
      "../git/process-runner.ts",
      "../git/process-runner",
      "../../main/git/../git/process-runner.js",
    ]) {
      expect(restrictedImportsIn(plantQ(specifier), at("plant-q")), specifier).toEqual([
        "src/main/git/process-runner.ts: createProcessRunner",
      ]);
    }
    // On a case-insensitive volume the folded spelling resolves; on CI's it names no file.
    const folded = "../git/Process-Runner.js";
    if (existsSync(join(GITHUB_DIR, "../git/Process-Runner.ts"))) {
      expect(restrictedImportsIn(plantQ(folded), at("plant-q")), folded).toEqual([
        "src/main/git/process-runner.ts: createProcessRunner",
      ]);
    } else {
      expect(importShapesIn(plantQ(folded), at("plant-q")), folded).toEqual(["unresolvedImport"]);
    }
    for (const specifier of ["../git/process-runner/", "../git/process-runner.mjs", "../git"]) {
      expect(importShapesIn(plantQ(specifier), at("plant-q")), specifier).toEqual([
        "unresolvedImport",
      ]);
    }
    expect(restrictedImportsIn('import { createGh } from "./gh/gh.js";', at("plant-q"))).toEqual([
      "src/main/github/gh/gh.ts: createGh",
    ]);
    expect(restrictedImportsIn('export * from "./gh-fixture.js";', at("plant-q"))).toEqual([
      "src/main/github/gh-fixture.ts: *",
    ]);
  });

  it("does not compile: the engine takes a launcher, not a program", { timeout: 120_000 }, () => {
    const errors = compileErrorsOf({
      [at("plant-q")]: plantQ("../git/process-runner.js"),
      [at("plant-control")]: COMPILE_CONTROL,
    });
    expect(errors[at("plant-control")]).toEqual([]);
    expect(errors[at("plant-q")]?.join("\n")).toMatch(
      /Argument of type 'string' is not assignable to parameter of type 'Launch'/u,
    );
  });

  it("refuses a client built anywhere but index.ts", () => {
    expect(restrictedImportsIn('import * as client from "./client";', at("plant-s"))).toEqual([
      "src/main/github/client.ts: createGitHubClient",
    ]);
    expect(
      restrictedImportsIn('import { createGitHubClient } from "./client";', at("plant-s")),
    ).toEqual(["src/main/github/client.ts: createGitHubClient"]);
    expect(
      restrictedImportsIn('import { createGitHubClient } from "./client";', INDEX_FILE),
    ).toEqual([]);
  });

  it("imports what could run another program only where RESTRICTED_MODULES allows, anywhere under src/", () => {
    const offenders = sourceFiles(SRC).flatMap((path) =>
      restrictedImportsIn(readFileSync(path, "utf8"), path).map(
        (over) => `${relative(ROOT, path)} → ${over}`,
      ),
    );
    expect(offenders).toEqual([]);
    expect(
      runtimeImportsOf(
        readFileSync(join(ROOT, "src/main/git/runner.ts"), "utf8"),
        join(ROOT, "src/main/git/runner.ts"),
      ).has(join(ROOT, "src/main/git/process-runner.ts")),
    ).toBe(true);
  });
});

describe("never submit: modules are loaded only from the lists", () => {
  it("refuses a module loaded by a computed name, and every other loader", () => {
    expect(requestShapesIn(PLANT_P)).toEqual(["computedLoader"]);
    for (const planted of [
      "const cp = require(name);",
      "const cp = module.require(name);",
      'const cp = module.require("child_process");',
      "const req = createRequire(import.meta.url);",
      'process.binding("spawn_sync");',
      'process.getBuiltinModule("node:child_process");',
      'process.dlopen(module, "/tmp/x.node");',
      'eval("require")("child_process");',
      'new Function("return require")();',
      'import { createRequire } from "node:module";',
      'import vm from "node:vm";',
      'import { Worker } from "node:worker_threads";',
      'import { utilityProcess } from "electron";',
    ]) {
      expect(
        [...requestShapesIn(planted), ...ghShapesIn(planted)].filter((shape) =>
          ["computedLoader", "loader", "childProcess"].includes(shape),
        ).length,
        planted,
      ).toBeGreaterThan(0);
    }
    expect(requestShapesIn('const { x } = await import("./x");')).toEqual([]);
  });

  it("admits Notification and powerMonitor for the background check, and nothing beside them", () => {
    expect(requestShapesIn('import { Notification, powerMonitor } from "electron";')).toEqual([]);
    for (const planted of [
      'import { systemPreferences } from "electron";',
      'import { Notification, session } from "electron";',
      'import { powerMonitor, powerSaveBlocker } from "electron";',
    ]) {
      expect(requestShapesIn(planted), planted).toContain("electronExport");
    }
    expect(
      requestShapesIn(
        'note.on("click", () => win.webContents.session.webRequest.onBeforeSendHeaders(listen));',
      ),
    ).toContain("sessionHook");
  });

  it("imports only what resolves, from builtins and packages on the lists, everywhere scanned", () => {
    const files = SCANNED.flatMap((dir) => sourceFiles(dir));
    const offenders = files.flatMap((path) => {
      const allowed = new Set(SPAWNING_FILES.has(path) ? ["childProcess"] : []);
      const shapes = importShapesIn(readFileSync(path, "utf8"), path).filter(
        (shape) => !allowed.has(shape),
      );
      return shapes.length === 0 ? [] : [`${relative(ROOT, path)}: ${shapes.join(", ")}`];
    });
    expect(offenders).toEqual([]);
    const used = { builtins: new Set<string>(), packages: new Set<string>() };
    for (const path of files) {
      const source = ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.Latest);
      for (const reference of moduleReferencesIn(source)) {
        const target = resolveSpecifier(reference.specifier, path);
        if (!reference.typeOnly && target.kind === "builtin") used.builtins.add(target.name);
        if (!reference.typeOnly && target.kind === "package" && !TEST_SUPPORT_FILES.has(path)) {
          used.packages.add(target.name);
        }
      }
    }
    expect([...used.builtins].toSorted()).toEqual([...ALLOWED_BUILTINS.keys()].toSorted());
    expect([...used.packages].toSorted()).toEqual([...ALLOWED_PACKAGES.keys()].toSorted());
  });
});
