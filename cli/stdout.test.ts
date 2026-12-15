import { spawn } from "node:child_process";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  BULK_COVERABLE_LINES,
  bulkyRepo,
  draftFolderOf,
  installBundle,
  rvw,
  SPAWN_SUITE_TIMEOUT_MS,
  type ForeignRepo,
  type InstalledCli,
} from "./fixtures";
import { capturePatch } from "./git";

vi.setConfig({ testTimeout: SPAWN_SUITE_TIMEOUT_MS, hookTimeout: SPAWN_SUITE_TIMEOUT_MS });

const PIPE_BUFFER_BYTES = 64 * 1024;

let cli: InstalledCli;
let bulky: ForeignRepo;
const roots: string[] = [];

beforeAll(() => {
  cli = installBundle();
  bulky = bulkyRepo();
  roots.push(cli.root, bulky.path);
});

afterAll(() => {
  for (const root of roots) {
    rmSync(root, { recursive: true, force: true });
  }
});

describe("rvw writes all of stdout, even past the pipe buffer", () => {
  it("prints a multi-megabyte patch byte for byte down a pipe", () => {
    const expected = capturePatch(process.env, bulky.path, bulky.base, bulky.head);
    if (!expected.ok) throw new Error(`fixture capture failed: ${expected.message}`);
    expect(Buffer.byteLength(expected.patch)).toBeGreaterThan(1024 * 1024);

    const result = rvw(cli, bulky, ["diff", "--base", bulky.base, "--head", bulky.head]);
    expect(result.status, result.stderr).toBe(0);
    expect(Buffer.byteLength(result.stdout)).toBeGreaterThan(PIPE_BUFFER_BYTES);
    expect(result.stdout).toBe(expected.patch);
  });

  it("emits a complete --coverage --json report on a diff far past the buffer", () => {
    const out = join(bulky.path, "bulk.reviewer");
    const draft = draftFolderOf(bulky, {
      comments: [{ file: "bulk.txt", side: "additions", startLine: 1, endLine: 1, body: "why" }],
      layers: [
        {
          label: "Head",
          summary: "the first lines only",
          ranges: [{ file: "bulk.txt", side: "additions", startLine: 1, endLine: 10 }],
        },
      ],
    });
    const emitted = rvw(cli, bulky, ["emit", draft, "--no-open", "--out", out]);
    expect(emitted.status, emitted.stderr).toBe(0);

    const checked = rvw(cli, bulky, ["check", out, "--coverage", "--json"]);
    expect(checked.status, checked.stderr).toBe(0);
    expect(Buffer.byteLength(checked.stdout)).toBeGreaterThan(PIPE_BUFFER_BYTES);

    const report = JSON.parse(checked.stdout) as {
      stage: string;
      complete: boolean;
      coverage: { headline: { coverableChangedLines: number }; uncoveredSpans: unknown[] };
    };
    expect(report.stage).toBe("coverage");
    expect(report.complete).toBe(false);
    expect(report.coverage.headline.coverableChangedLines).toBe(BULK_COVERABLE_LINES);
    expect(report.coverage.uncoveredSpans.length).toBeGreaterThan(1000);
  });
});

describe("rvw lets a reader stop reading", () => {
  it("ends quietly with its own exit code when the pipe closes early, as `| head` does", async () => {
    const child = spawn("node", [cli.bundle, "diff", "--base", bulky.base, "--head", bulky.head], {
      cwd: bulky.path,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stderr = "";
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.stdout.once("data", () => {
      child.stdout.destroy();
    });
    const code = await new Promise<number | null>((resolve) => {
      child.on("close", (status) => resolve(status));
    });

    expect(stderr).not.toContain("EPIPE");
    expect(stderr).not.toContain("Error");
    expect(stderr).not.toContain("    at ");
    expect(code).toBe(0);
  });
});
