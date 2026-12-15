import { join } from "node:path";
import { tmpdir } from "node:os";
import { describe, expect, it } from "vitest";
import { jsonLayout } from "./errors";
import { runCli } from "./fixtures";

const MISSING = join(tmpdir(), "rvw-errors-test-missing.reviewer.zip");

const VERB_RUNS: readonly (readonly string[])[] = [
  ["schema"],
  ["components"],
  ["skills"],
  ["check", MISSING],
  ["open", MISSING],
  ["emit", "--out", "not-a-review.txt"],
  ["diff", "--repo", join(tmpdir(), "rvw-errors-test-no-repo")],
];

describe("jsonLayout", () => {
  it("is prose with neither flag, compact under --json, and pretty under --pretty alone", () => {
    expect(jsonLayout({})).toBe(null);
    expect(jsonLayout({ json: true })).toBe("compact");
    expect(jsonLayout({ pretty: true })).toBe("pretty");
    expect(jsonLayout({ json: true, pretty: true })).toBe("pretty");
  });
});

describe("--json and --pretty on every verb", () => {
  it.each(VERB_RUNS)("rvw %s --json prints one line of JSON", async (...args) => {
    const result = await runCli([...args, "--json"]);
    expect(result.stdout.endsWith("\n")).toBe(true);
    expect(result.stdout.trimEnd().includes("\n")).toBe(false);
    expect(() => JSON.parse(result.stdout) as unknown).not.toThrow();
  });

  it.each(VERB_RUNS)("rvw %s --pretty prints the same document indented", async (...args) => {
    const compact = await runCli([...args, "--json"]);
    const pretty = await runCli([...args, "--pretty"]);
    expect(pretty.code).toBe(compact.code);
    const document: unknown = JSON.parse(compact.stdout);
    expect(pretty.stdout).toBe(`${JSON.stringify(document, null, 2)}\n`);
  });
});
