import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { realpathSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { ReviewArtifact, type ReviewStamp } from "../../shared/review";
import { filesOfArtifact } from "../../shared/review-files/write";
import { REVIEW_MAX_BYTES } from "../../shared/node/review-store/limits";
import {
  sealedFiles,
  writeReviewFolder,
  writeReviewZip,
} from "../../shared/node/review-store/write";
import { importReviewFromPath, reviewOpenFromArgv } from "./guard";

// The guard is the one seam every open path funnels through: a path — dropped,
// picked, or from argv — is untrusted until each check here has passed, and no byte
// is read until the size cap has. These prove the negatives: a bad input becomes a
// typed failure, never a crash, an unbounded read, or a parse of something the
// extension already disqualified.

let tempDirs: string[] = [];

function makeDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "reviewer-guard-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs) {
    rmSync(dir, { recursive: true, force: true });
  }
  tempDirs = [];
});

const VALID_ARTIFACT = JSON.stringify({
  repo: "/repos/app",
  base: "main",
  head: "a".repeat(40),
  comments: [
    { file: "src/a.ts", side: "additions", startLine: 10, endLine: 12, body: "look here" },
  ],
  layers: [],
});

/** The temp directory as the shell keys a review under it: `/var` is a link on macOS. */
function realpathOf(dir: string): string {
  return realpathSync(dir);
}

function fixedStamp(): ReviewStamp {
  return {
    newId: () => "11111111-1111-4111-8111-111111111111",
  };
}

/** `VALID_ARTIFACT` as `rvw emit` writes it: the folder's files, sealed with their digest. */
function sealedReviewFiles(): Map<string, Uint8Array> {
  const sealed = sealedFiles(filesOfArtifact(ReviewArtifact.parse(JSON.parse(VALID_ARTIFACT))));
  if (!sealed.ok) {
    throw new Error("the fixture artifact did not seal");
  }
  return new Map(sealed.files);
}

async function writeFolder(dir: string, name: string): Promise<string> {
  const path = join(dir, name);
  const written = await writeReviewFolder(path, sealedReviewFiles());
  if (!written.ok) {
    throw new Error(`the fixture folder was not written: ${written.code}`);
  }
  return path;
}

function writeReview(dir: string, name: string, content: string): string {
  const path = join(dir, name);
  writeFileSync(path, content, "utf8");
  return path;
}

describe("importReviewFromPath", () => {
  it("returns the stamped review for a valid .reviewer.json", async () => {
    const path = writeReview(makeDir(), "x.reviewer.json", VALID_ARTIFACT);

    const result = await importReviewFromPath(path, fixedStamp());

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.review.comments).toHaveLength(1);
      expect(result.review.comments[0]?.id).toBe("11111111-1111-4111-8111-111111111111");
      expect(result.review.repo).toEqual({ path: "/repos/app", name: "app" });
    }
  });

  it("rejects a wrong extension before reading — valid review bytes in a .txt still fail", async () => {
    // The content IS a valid review; only the extension is wrong. wrongExtension
    // (not invalidContent/opened) proves the extension gate ran before any read
    // or parse.
    const path = writeReview(makeDir(), "x.txt", VALID_ARTIFACT);

    const result = await importReviewFromPath(path, fixedStamp());

    expect(result).toEqual({ ok: false, failure: { code: "wrongExtension" } });
  });

  it("rejects an over-cap file before reading its bytes", async () => {
    // A sparse file one byte past the cap: its bytes are all-zero (invalid JSON),
    // so tooLarge — not invalidContent — proves size was checked from stat before
    // the read. Sparse via truncate keeps the test instant.
    const path = join(makeDir(), "big.reviewer.json");
    writeFileSync(path, "");
    truncateSync(path, REVIEW_MAX_BYTES + 1);

    const result = await importReviewFromPath(path, fixedStamp());

    expect(result).toEqual({ ok: false, failure: { code: "tooLarge" } });
  });

  it("returns fileNotFound for a nonexistent path", async () => {
    const path = join(makeDir(), "missing.reviewer.json");

    const result = await importReviewFromPath(path, fixedStamp());

    expect(result).toEqual({ ok: false, failure: { code: "fileNotFound" } });
  });

  it("propagates invalidContent for a malformed .reviewer.json without throwing", async () => {
    const path = writeReview(makeDir(), "bad.reviewer.json", "{ not valid json");

    const result = await importReviewFromPath(path, fixedStamp());

    // The reason rides along so the banner can say more than "not a review": these bytes
    // were never a JSON document, and `JSON.parse`'s own message names where it gave up.
    expect(result).toEqual({
      ok: false,
      failure: { code: "invalidContent", reason: expect.stringContaining("JSON") },
    });
  });

  it("rejects a source ref smuggling a spawn flag as invalidContent, never a spawn", async () => {
    // A hand-tampered artifact whose `base` is a git flag, not a ref. The
    // guard never spawns git — but even reaching one is barred: the same ref schema
    // that guards a `git` child fails the parse, so the disk→guard→import path lands
    // invalidContent, exactly as a garbage or over-cap artifact does.
    const tampered = JSON.stringify({
      repo: "/repos/app",
      base: "--upload-pack=/tmp/evil",
      head: "main",
      comments: [],
      layers: [],
    });
    const path = writeReview(makeDir(), "tampered.reviewer.json", tampered);

    const result = await importReviewFromPath(path, fixedStamp());

    // …and the reason names the field that failed, so the same banner serves the reader who
    // hand-edited a review badly and the one who was handed a tampered one.
    expect(result).toEqual({
      ok: false,
      failure: { code: "invalidContent", reason: expect.stringContaining("base") },
    });
  });

  it("refuses a directory named like a JSON review, which a folder review is never called", async () => {
    const dir = makeDir();
    const path = join(dir, "adir.reviewer.json");
    mkdirSync(path);

    const result = await importReviewFromPath(path, fixedStamp());

    expect(result).toEqual({ ok: false, failure: { code: "wrongType", expected: "file" } });
  });

  it("refuses a plain directory: only a name ending .reviewer is a folder review", async () => {
    const result = await importReviewFromPath(makeDir(), fixedStamp());

    expect(result).toEqual({ ok: false, failure: { code: "wrongExtension" } });
  });

  it("refuses a file named like a folder review", async () => {
    const path = writeReview(makeDir(), "x.reviewer", VALID_ARTIFACT);

    const result = await importReviewFromPath(path, fixedStamp());

    expect(result).toEqual({ ok: false, failure: { code: "wrongType", expected: "folder" } });
  });

  it("reads a .reviewer folder into the same review its JSON gives, its digest matching", async () => {
    const dir = makeDir();
    const folder = await importReviewFromPath(await writeFolder(dir, "x.reviewer"), fixedStamp());
    const json = await importReviewFromPath(
      writeReview(dir, "x.reviewer.json", VALID_ARTIFACT),
      fixedStamp(),
    );

    expect(folder.ok && json.ok).toBe(true);
    if (folder.ok && json.ok) {
      expect(folder.review).toEqual({ ...json.review, digest: "matches" });
      expect(folder.path).toBe(join(realpathOf(dir), "x.reviewer"));
    }
  });

  it("reads a .reviewer.zip into the same review, keyed by the zip's own path", async () => {
    const dir = makeDir();
    const path = join(dir, "x.reviewer.zip");
    await writeReviewZip(path, sealedReviewFiles());
    const folder = await importReviewFromPath(await writeFolder(dir, "x.reviewer"), fixedStamp());

    const zip = await importReviewFromPath(path, fixedStamp());

    expect(zip.ok && folder.ok).toBe(true);
    if (zip.ok && folder.ok) {
      expect(zip.review).toEqual(folder.review);
      expect(zip.path).toBe(join(realpathOf(dir), "x.reviewer.zip"));
    }
  });

  it("opens a folder edited after it was sealed, and says its digest differs", async () => {
    const path = await writeFolder(makeDir(), "x.reviewer");
    const finding = join(path, "findings", "010-look-here.md");
    appendFileSync(finding, "\nAnd one more line.\n");

    const result = await importReviewFromPath(path, fixedStamp());

    expect(result.ok && result.review.digest).toBe("differs");
  });

  it("names a file a folder holds that this build has no place for, and opens the rest", async () => {
    const path = await writeFolder(makeDir(), "x.reviewer");
    writeFileSync(join(path, "notes.txt"), "mine\n");

    const result = await importReviewFromPath(path, fixedStamp());

    expect(result.ok && result.review.leftOut).toEqual({
      fields: [],
      moreFields: 0,
      wholeFileRanges: 0,
      files: ["notes.txt"],
      moreFiles: 0,
    });
  });

  it("refuses a folder holding a link, naming the entry", async () => {
    const path = await writeFolder(makeDir(), "x.reviewer");
    symlinkSync("/etc/hosts", join(path, "findings", "020-hosts.md"));

    const result = await importReviewFromPath(path, fixedStamp());

    expect(result).toEqual({
      ok: false,
      failure: { code: "refusedEntry", name: "findings/020-hosts.md", reason: "link" },
    });
  });

  it("refuses a .reviewer.zip that is not a zip", async () => {
    const path = writeReview(makeDir(), "x.reviewer.zip", VALID_ARTIFACT);

    const result = await importReviewFromPath(path, fixedStamp());

    expect(result).toEqual({ ok: false, failure: { code: "notAZip", reason: "unreadable" } });
  });

  it("locates what the folder grammar refused, by file, line and column", async () => {
    const path = await writeFolder(makeDir(), "x.reviewer");
    writeFileSync(join(path, "findings", "010-look-here.md"), "no front matter\n");

    const result = await importReviewFromPath(path, fixedStamp());

    expect(result).toEqual({
      ok: false,
      failure: {
        code: "invalidContent",
        reason:
          "findings/010-look-here.md:1:1 has no front matter: the first line must be exactly ---, then key: value lines, then a line of exactly ---",
      },
    });
  });
});

describe("reviewOpenFromArgv", () => {
  it("resolves a relative arg against the working directory", () => {
    expect(reviewOpenFromArgv(["reviewer", "sub/x.reviewer.json"], "/work")).toEqual({
      path: resolve("/work", "sub/x.reviewer.json"),
      repo: null,
    });
  });

  it("keeps an absolute arg as-is", () => {
    expect(reviewOpenFromArgv(["reviewer", "/abs/x.reviewer.json"], "/work")).toEqual({
      path: "/abs/x.reviewer.json",
      repo: null,
    });
  });

  it("picks the trailing review arg past the launcher/cwd args", () => {
    expect(reviewOpenFromArgv(["electron", ".", "/abs/x.reviewer.json"], "/work")).toEqual({
      path: "/abs/x.reviewer.json",
      repo: null,
    });
  });

  it("returns null when no arg names a review (focus-only fallback)", () => {
    expect(reviewOpenFromArgv(["reviewer", "--flag"], "/work")).toBeNull();
  });

  it("reads the checkout `rvw open --repo` hands over, as the one token the launcher writes", () => {
    expect(
      reviewOpenFromArgv(["reviewer", "/abs/x.reviewer.json", "--repo=/src/app"], "/work"),
    ).toEqual({ path: "/abs/x.reviewer.json", repo: "/src/app" });
  });

  it("finds the switch wherever the command line put it, resolving a relative one against the cwd", () => {
    // Chromium may hand switches back ahead of the positional args, with its own mixed in.
    expect(
      reviewOpenFromArgv(
        ["reviewer", "--repo=app", "--allow-file-access-from-files", "/abs/x.reviewer.json"],
        "/work",
      ),
    ).toEqual({ path: "/abs/x.reviewer.json", repo: resolve("/work", "app") });
  });

  it("accepts a hand-typed `--repo <path>` pair, but never takes the artifact as its value", () => {
    expect(
      reviewOpenFromArgv(["reviewer", "/abs/x.reviewer.json", "--repo", "/src/app"], "/work"),
    ).toEqual({ path: "/abs/x.reviewer.json", repo: "/src/app" });
    expect(reviewOpenFromArgv(["reviewer", "--repo", "/abs/x.reviewer.json"], "/work")).toEqual({
      path: "/abs/x.reviewer.json",
      repo: null,
    });
  });

  it("reads a folder review, the slash a shell's tab completion leaves on it included", () => {
    expect(reviewOpenFromArgv(["reviewer", "sub/x.reviewer/"], "/work")).toEqual({
      path: resolve("/work", "sub/x.reviewer"),
      repo: null,
    });
  });

  it("reads a zipped review", () => {
    expect(reviewOpenFromArgv(["reviewer", "/abs/x.reviewer.zip"], "/work")).toEqual({
      path: "/abs/x.reviewer.zip",
      repo: null,
    });
  });

  it("never takes a switch for the review, whatever it ends with", () => {
    expect(reviewOpenFromArgv(["reviewer", "--user-data-dir=/tmp/x.reviewer"], "/work")).toBeNull();
  });

  it("ignores a --repo with no artifact beside it", () => {
    expect(reviewOpenFromArgv(["reviewer", "--repo=/src/app"], "/work")).toBeNull();
  });
});
