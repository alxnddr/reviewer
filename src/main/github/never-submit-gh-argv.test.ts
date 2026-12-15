import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { GhVersion } from "../../shared/github-posting";
import { COMPILE_CONTROL, compileErrorsOf } from "../../../test-support/source-scan/compile";
import {
  allowedGhShapes,
  GH_FORBIDDEN_FLAGS,
  GH_FORBIDDEN_TEXT,
  GH_TOKEN_NAMES,
  ghShapesIn,
} from "../../../test-support/source-scan/gh";
import { dataFiles, sourceFiles } from "../../../test-support/source-scan/modules";
import {
  DOCUMENTS_FILE,
  GH_CALL_FILE,
  GITHUB_DIR,
  IN_GITHUB,
  ROOT,
  SCANNED,
  SRC,
} from "../../../test-support/source-scan/paths";
import { requestShapesIn } from "../../../test-support/source-scan/requests";
import { GH_AUTH_STATUS, GH_VERSION, ghArgv, ghCallFor, ghStdin, type GhCall } from "./gh/call";
import { GRAPHQL } from "./graphql-documents";

vi.setConfig({ testTimeout: 60_000 });

const V2_106: GhVersion = { major: 2, minor: 106, patch: 1 };

const PLANT_N = `import type { Gh } from "./gh/gh";
export function plant(gh: Gh): void {
  const query = [["mut", "ation"].join(""), "{", ["submitPull", "RequestReview"].join(""), "}"].join(" ");
  gh.run({ kind: "graphql", body: "" }, { signal: new AbortController().signal, stdin: JSON.stringify({ query }) });
}`;
const PLANT_N_CALL = `import { createGitHubClient } from "./client";
import { GRAPHQL, type GraphqlDocument } from "./graphql-documents";
import type { GhCall } from "./gh/call";
export const call: GhCall = { kind: "graphql", document: GRAPHQL.COMMENT_STATE, variables: {} };`;
const PLANT_O = `import { createGitRunner } from "../git/runner";
export function plant(ghPath: string, query: string): unknown {
  return createGitRunner({ gitBinary: ghPath }).run({ cwd: "/", args: ["api", "-X", "POST", "graphql", "-f", \`query=\${query}\`] });
}`;

describe("never submit: gh is handed only the command lines gh/call.ts writes", () => {
  const at = (name: string): string => join(GITHUB_DIR, `${name}.ts`);

  it("refuses gh's flags outside gh/call.ts", () => {
    expect(ghShapesIn('const argv = ["api", "--method", "PUT", "--input", "-", path];')).toEqual([
      "ghWord",
    ]);
    expect(ghShapesIn("const h = '-H';")).toEqual(["ghWord"]);
    expect(allowedGhShapes(GH_CALL_FILE)).toEqual(new Set(["ghWord"]));
  });

  it("refuses what would read or hand over gh's token, anywhere", () => {
    for (const planted of [
      'execFile(gh, ["auth", "token"]);',
      'execFile(gh, ["auth", "status", "--show-token"]);',
      'const argv = ["auth", "login", "--with-token"];',
      "const run = `gh auth token --hostname github.com`;",
      'readFileSync(join(home, ".config", "gh", "hosts.yml"));',
      'const key = "oauth_token";',
      "const env = { ...base, GH_TOKEN: token };",
      "env.GITHUB_TOKEN = token;",
      'env["GH_ENTERPRISE_TOKEN"] = token;',
    ]) {
      expect(ghShapesIn(planted), planted).toContain("ghForbidden");
    }
  });

  it("refuses the gh api flags that build a request or answer of gh's own", () => {
    for (const flag of [
      "--field",
      "--raw-field",
      "--paginate",
      "--slurp",
      "--jq",
      "--template",
      "--cache",
      "--preview",
    ]) {
      expect(ghShapesIn(`const argv = ["api", "${flag}", "x"];`), flag).toContain("ghForbidden");
    }
    expect(ghShapesIn("const argv = `api --field=body=hi graphql`;")).toContain("ghForbidden");
  });

  it("lets the app's own words through", () => {
    expect(ghShapesIn('const auth = { kind: "token", scope: "*" };')).toEqual([]);
    expect(ghShapesIn('const a = ["auth", "status"];')).toEqual([]);
    expect(ghShapesIn('const tokens = "tokenSource"; // GH_TOKEN in prose')).toEqual([]);
  });

  it("can hand gh exactly these command lines", () => {
    const made = (url: string, init: RequestInit, version = V2_106): GhCall => {
      const result = ghCallFor(url, init, version);
      if (!result.ok) {
        throw new Error(result.refused);
      }
      return result.call;
    };
    expect(ghArgv(GH_VERSION)).toEqual(["--version"]);
    expect(ghStdin(GH_VERSION)).toBeNull();
    expect(ghArgv(GH_AUTH_STATUS)).toEqual([
      "auth",
      "status",
      "--json",
      "hosts",
      "--hostname",
      "github.com",
      "--active",
    ]);
    const get = made("https://api.github.com/repos/o/r/pulls/1", {
      method: "GET",
      headers: { Accept: "application/vnd.github+json" },
    });
    expect(ghStdin(get)).toBeNull();
    expect(ghArgv(get)).toEqual([
      "api",
      "--hostname",
      "github.com",
      "--method",
      "GET",
      "--include",
      "-H",
      "Accept: application/vnd.github+json",
      "-H",
      "X-GitHub-Api-Version: 2026-03-10",
      "--",
      "/repos/o/r/pulls/1",
    ]);
    expect(
      ghArgv(
        made("https://api.github.com/repos/o/r/compare/a...b", {
          method: "GET",
          headers: { Accept: "application/vnd.github.diff", "If-None-Match": 'W/"abc"' },
        }),
      ),
    ).toEqual([
      "api",
      "--hostname",
      "github.com",
      "--method",
      "GET",
      "--include",
      "-H",
      "Accept: application/vnd.github.diff",
      "-H",
      "X-GitHub-Api-Version: 2026-03-10",
      "-H",
      'If-None-Match: W/"abc"',
      "--allow-escape-sequences",
      "--",
      "/repos/o/r/compare/a...b",
    ]);
    const variables = { id: "PRRC_1" };
    const graphql = made("https://api.github.com/graphql", {
      method: "POST",
      body: JSON.stringify({ query: GRAPHQL.COMMENT_STATE, variables }),
    });
    expect(ghStdin(graphql)).toBe(JSON.stringify({ query: GRAPHQL.COMMENT_STATE, variables }));
    expect(ghArgv(graphql)).toEqual([
      "api",
      "--hostname",
      "github.com",
      "--method",
      "POST",
      "--include",
      "--input",
      "-",
      "graphql",
    ]);
  });

  it("refuses gh's one-letter request flags outside the files that hand them to another program", () => {
    for (const planted of [
      'const argv = ["api", "graphql", "-f", query];',
      'const argv = ["api", "-X", "POST", "graphql"];',
      'const argv = ["api", "-Fquery=@file"];',
      "const argv = [`-f${'query'}=x`];",
      'const argv = ["api", "-q", ".x", "-t", "{{.}}", "-p", "corsair"];',
    ]) {
      expect(ghShapesIn(planted, at("plant-q")), planted).toContain("ghShortFlag");
      expect(allowedGhShapes(at("plant-q")).has("ghShortFlag")).toBe(false);
    }
    expect(ghShapesIn('const argv = ["-z", "-c", "-ilc", "--quiet"];')).toEqual([]);
  });

  it(
    "refuses a gh run or a git binary by type: neither plant compiles, and what they reach for does",
    { timeout: 120_000 },
    () => {
      const errors = compileErrorsOf({
        [at("plant-n")]: PLANT_N,
        [at("plant-n-call")]: PLANT_N_CALL,
        [at("plant-o")]: PLANT_O,
        [at("plant-control")]: COMPILE_CONTROL,
      });
      expect(errors[at("plant-control")]).toEqual([]);
      expect(errors[at("plant-n")]?.join("\n")).toMatch(
        /Property 'run' does not exist on type 'Gh'/u,
      );
      expect(errors[at("plant-n-call")]?.join("\n")).toMatch(/\[minted\]/u);
      expect(errors[at("plant-o")]?.join("\n")).toMatch(/'gitBinary' does not exist/u);
    },
  );

  it("refuses a call minted by a cast, and any type escape under src/main/github", () => {
    expect(requestShapesIn("const c = x as GhCall;", IN_GITHUB)).toEqual(
      expect.arrayContaining(["mintedCall", "typeEscape"]),
    );
    expect(requestShapesIn("const c = x as GhCall;", "/elsewhere.ts")).toEqual(["mintedCall"]);
    for (const escape of [
      "const c = x as typeof GH_VERSION;",
      "const c = x as Parameters<typeof ghArgv>[0];",
      "const c = <Parameters<typeof ghArgv>[0]>x;",
      "function isCall(x: unknown): x is GhCall { return true; }",
      "function check(x: unknown): asserts x is GhCall {}",
    ]) {
      expect(requestShapesIn(escape, IN_GITHUB), escape).toContain("typeEscape");
    }
    expect(requestShapesIn("return shape as GhCall;", GH_CALL_FILE)).toEqual(["mintedCall"]);
    expect(requestShapesIn("return shape as GhCall;", DOCUMENTS_FILE)).toEqual(
      expect.arrayContaining(["mintedCall", "typeEscape"]),
    );
  });

  it("spawns, spells gh's flags and names gh's token only where allowed, anywhere under src/", () => {
    const everywhere = sourceFiles(SRC);
    expect(everywhere.length).toBeGreaterThan(SCANNED.flatMap((dir) => sourceFiles(dir)).length);
    const offenders = everywhere.flatMap((path) => {
      const allowed = allowedGhShapes(path);
      const shapes = ghShapesIn(readFileSync(path, "utf8"), path).filter(
        (shape) => !allowed.has(shape),
      );
      return shapes.length === 0 ? [] : [`${relative(ROOT, path)}: ${shapes.join(", ")}`];
    });
    expect(offenders).toEqual([]);
    const dataOffenders = dataFiles(SRC).filter((path) => {
      const text = readFileSync(path, "utf8");
      return (
        GH_FORBIDDEN_TEXT.test(text) ||
        [...GH_FORBIDDEN_FLAGS, ...GH_TOKEN_NAMES].some((word) => text.includes(word))
      );
    });
    expect(dataOffenders.map((path) => relative(ROOT, path))).toEqual([]);
  });
});
