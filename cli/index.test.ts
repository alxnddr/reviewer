import { spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { ReviewArtifact } from "../src/shared/review";
import { SPAWN_SUITE_TIMEOUT_MS, writeSealedFolder } from "./fixtures";

// Real processes, so not the 5s default — see `SPAWN_SUITE_TIMEOUT_MS` for why and how long.
vi.setConfig({ testTimeout: SPAWN_SUITE_TIMEOUT_MS, hookTimeout: SPAWN_SUITE_TIMEOUT_MS });

// The exit-code contract on the *real* process: Stricli's `run` leaves a code in the context,
// and index.ts collapses it to 0/1/2 and leaves that in `process.exitCode`.
// The in-process suite (app.test.ts) proves the routing; this proves the wiring — that
// the shipped entrypoint, invoked as an agent invokes it, actually exits with those
// codes, including the negative Stricli failure codes normalized to 2.

const VALID_ARTIFACT = JSON.stringify({
  repo: "/repo",
  base: "main",
  head: "feature",
  patch: [
    "diff --git a/src/bar.ts b/src/bar.ts",
    "index 3333333..4444444 100644",
    "--- a/src/bar.ts",
    "+++ b/src/bar.ts",
    "@@ -1,2 +1,3 @@",
    " keep1",
    "+added2",
    " keep3",
    "",
  ].join("\n"),
  comments: [{ file: "src/bar.ts", side: "additions", startLine: 2, endLine: 2, body: "note" }],
  layers: [
    {
      label: "Leaf",
      summary: "child",
      // A stop, so it points at code: a layer with no ranges of its own is a heading, and
      // a heading with nothing under it is what the gate refuses.
      ranges: [{ file: "src/bar.ts", side: "additions", startLine: 2, endLine: 2 }],
    },
  ],
});

/** The artifact `text` as the sealed folder `rvw emit` writes. */
function fixture(text: string): string {
  const root = join(mkdtempSync(join(tmpdir(), "reviewer-rvw-")), "artifact.reviewer");
  writeSealedFolder(root, ReviewArtifact.parse(JSON.parse(text)));
  return root;
}

function rvw(args: readonly string[]): {
  status: number | null;
  stdout: string;
  stderr: string;
} {
  // Invoked through the `cli` script so the test also proves package.json forwards the
  // verb + args to the entrypoint — the exact `bun run cli check …` path an agent uses.
  const result = spawnSync("bun", ["run", "cli", ...args], {
    cwd: process.cwd(),
    encoding: "utf8",
  });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

describe("rvw entrypoint exit codes (real process)", () => {
  it("exits 0 on a valid artifact", () => {
    expect(rvw(["check", fixture(VALID_ARTIFACT)]).status).toBe(0);
  });

  it("exits 1 on a mis-anchored artifact", () => {
    const misAnchored = JSON.parse(VALID_ARTIFACT) as { comments: unknown[] };
    misAnchored.comments = [
      { file: "src/bar.ts", side: "additions", startLine: 900, endLine: 900, body: "drifted" },
    ];
    const { status, stderr } = rvw(["check", fixture(JSON.stringify(misAnchored))]);
    expect(status).toBe(1);
    expect(stderr).toContain("does not place");
  });

  it("exits 2 when the artifact cannot be read", () => {
    const { status, stderr } = rvw(["check", join(tmpdir(), "reviewer-rvw-missing.json")]);
    expect(status).toBe(2);
    expect(stderr).toContain("cannot read");
  });

  it("exits 2 on an unknown verb (Stricli's negative code normalized to shell-cannot-run)", () => {
    expect(rvw(["frobnicate"]).status).toBe(2);
  });

  // The agent header, on the real streams: what a bare `rvw` actually shows an agent that
  // has been told the tool's name and nothing else. It has to be above Stricli's usage
  // block, not inside the description Stricli prints after it.
  it("opens a bare run and --help with the skill to read, ahead of the usage listing", () => {
    for (const args of [[], ["--help"]]) {
      const { stdout } = rvw(args);
      expect(stdout).toContain("rvw skills present-review");
      expect(stdout.indexOf("rvw skills present-review")).toBeLessThan(stdout.indexOf("USAGE"));
    }
  });

  it("keeps the header out of machine-read output", () => {
    expect(rvw(["schema", "--json"]).stdout).not.toContain("AGENTS START HERE");
  });
});
