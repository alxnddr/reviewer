import { join } from "node:path";
import { tmpdir } from "node:os";
import { describe, expect, it } from "vitest";
import { jsonLayout } from "./errors";
import { runCli } from "./fixtures";

// Every verb's `--json` goes through one writer, so the layout is one decision: compact by
// default, indented under `--pretty`, which implies `--json`. Driven through every verb that has
// a JSON form, because the property that can break is a verb that reads `flags.json` itself and
// so ignores `--pretty`, or prints prose for it. A verb with no repo to read answers with its
// cannot-run envelope, which is the same writer and so the same claim.

const MISSING = join(tmpdir(), "rvw-errors-test-missing.reviewer.json");

/** One run per verb that has a JSON form, each cheap enough to need no fixture repo. */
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
