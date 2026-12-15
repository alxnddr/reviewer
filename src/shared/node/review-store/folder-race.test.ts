import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { readReviewSource } from "./read";

type Hook = { call: "open" | "readdir"; suffix: string; run: () => void };

const hooks = vi.hoisted(() => {
  const state: { next: Hook | null } = { next: null };
  return state;
});

vi.mock("node:fs/promises", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:fs/promises")>();
  const before = (call: Hook["call"], path: unknown): void => {
    const hook = hooks.next;
    if (hook !== null && hook.call === call && String(path).endsWith(hook.suffix)) {
      hooks.next = null;
      hook.run();
    }
  };
  return {
    ...real,
    open: async (...args: Parameters<typeof real.open>) => {
      before("open", args[0]);
      return await real.open(...args);
    },
    readdir: async (path: string) => {
      before("readdir", path);
      return await real.readdir(path);
    },
  };
});

const ROOT = realpathSync(mkdtempSync(join(tmpdir(), "rvw-race-")));
let scratches = 0;

function scratch(): string {
  scratches += 1;
  const dir = join(ROOT, String(scratches));
  mkdirSync(dir);
  return dir;
}

afterAll(() => {
  spawnSync("rm", ["-rf", ROOT]);
});

function reviewAndOutside(): { review: string; outside: string } {
  const root = scratch();
  const review = join(root, "a.reviewer");
  const files: [string, string][] = [
    ["review.json", "{}"],
    ["findings/001-a.md", "an honest finding"],
  ];
  for (const [path, text] of files) {
    mkdirSync(dirname(join(review, path)), { recursive: true });
    writeFileSync(join(review, path), text);
  }
  const outside = join(root, "outside");
  mkdirSync(outside);
  writeFileSync(join(outside, "001-a.md"), "SECRET");
  return { review, outside };
}

function swapFindings(review: string, outside: string): void {
  renameSync(join(review, "findings"), join(review, "..", "moved"));
  symlinkSync(outside, join(review, "findings"));
}

describe("a folder swapped while it is read", () => {
  it("refuses a folder swapped for a link after the walk, instead of reading through it", async () => {
    const { review, outside } = reviewAndOutside();
    hooks.next = { call: "open", suffix: "001-a.md", run: () => swapFindings(review, outside) };
    expect(await readReviewSource(review)).toEqual({
      ok: false,
      code: "changedWhileReading",
      name: "findings/001-a.md",
    });
  });

  it("refuses a folder swapped for a link between its lstat and its listing", async () => {
    const { review, outside } = reviewAndOutside();
    hooks.next = { call: "readdir", suffix: "findings", run: () => swapFindings(review, outside) };
    expect(await readReviewSource(review)).toEqual({
      ok: false,
      code: "changedWhileReading",
      name: "findings",
    });
  });

  it("refuses a file replaced by another after the walk, even one no larger", async () => {
    const { review, outside } = reviewAndOutside();
    const finding = join(review, "findings", "001-a.md");
    hooks.next = {
      call: "open",
      suffix: "001-a.md",
      run: () => renameSync(join(outside, "001-a.md"), finding),
    };
    expect(await readReviewSource(review)).toEqual({
      ok: false,
      code: "changedWhileReading",
      name: "findings/001-a.md",
    });
  });
});
