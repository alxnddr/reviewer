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

// A folder swapped while it is being read. A race cannot be timed from outside, so `node:fs/promises`
// is wrapped and a hook runs once, inside the call named, before the real one: the swap lands
// exactly between the walk and the read, or between a folder's `lstat` and its listing. This is
// the mock the repository allows, a dependency standing in for another process writing the disk,
// with the whole read still exercised. Each swap puts a link to a folder outside the review in
// place of one inside, holding a file of the same name and no larger, so only the identity check
// can tell.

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

// One directory for the file's scratch and one `rm` at the end, as `review-store.test.ts` does
// and says why.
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

/** A review folder holding `files`, and beside it a folder outside the review holding
 * `001-a.md`. */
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

/** Moves `findings/` out of the review and links the outside folder in its place. */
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
