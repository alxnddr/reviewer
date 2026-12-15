import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { GitHubPostRecord } from "../../shared/github-posting";
import { NO_PROGRESS, type ReadProgress } from "../../shared/review-progress";
import { createProgressStore, pendingDraftCount, progressFileName } from "./progress";

// The artifact-scoped progress store, against real directories — which is where all of its
// interesting behaviour lives. The store's whole promise is that a record it cannot
// understand costs one review's ring and nothing else, and the only way to prove that is to
// put a broken record on a disk next to a good one and read both.

let tempDirs: string[] = [];

function makeDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "reviewer-progress-"));
  tempDirs.push(dir);
  return join(dir, "progress");
}

afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of tempDirs) {
    rmSync(dir, { recursive: true, force: true });
  }
  tempDirs = [];
});

const REVIEW = "/Users/dev/.rvw/reviews/app-main-feature-1700000000000.reviewer.zip";
const OTHER = "/Users/dev/.rvw/reviews/api-main-fix-1700000000001.reviewer.zip";

function progress(overrides: Partial<ReadProgress> = {}): ReadProgress {
  return {
    readFiles: { "src/a.ts": "modified::aaa..bbb", "src/b.ts": "added::..ccc" },
    collapsedFiles: ["src/a.ts"],
    foldsSeeded: true,
    readTotal: 7,
    resolvedComments: { "9d534093": { note: "Retries are bounded upstream." } },
    ...overrides,
  };
}

/** A real artifact file on a disk of its own, outside any progress directory. The sweep no
 * longer asks the directory it was handed whether a record is an orphan — it goes and looks
 * for the artifact the record names — so proving that needs a file that is actually there. */
function makeArtifact(name: string): string {
  const dir = mkdtempSync(join(tmpdir(), "reviewer-artifact-"));
  tempDirs.push(dir);
  const file = join(dir, name);
  writeFileSync(file, "{}", "utf8");
  // By its real path, as the guard answers it and a session holds it: the temp directory is
  // reached through a link on macOS (`/var` is `/private/var`), and the store names a record by
  // the real path whatever it is handed, so a test reading the file by name must use that one.
  return realpathSync(file);
}

/** Put arbitrary bytes where a given review's record belongs — the only way to stage the
 * damaged, hand-edited, and from-the-future records the store has to survive. */
function writeRaw(dir: string, artifactPath: string, bytes: string): string {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, progressFileName(artifactPath));
  writeFileSync(file, bytes, "utf8");
  return file;
}

describe("createProgressStore", () => {
  it("round-trips a review's marks, folds, and denominator", async () => {
    const store = createProgressStore(makeDir());
    await store.write(REVIEW, progress());
    expect(await store.read(REVIEW)).toEqual(progress());
  });

  it("reads a record written before comment marks and fold seeding existed", async () => {
    // The version envelope's whole job, exercised at the two fields that have crossed it: a
    // v1 record from the build before `resolvedComments` and `foldsSeeded` still parses (both
    // keys default), and the reader loses nothing they had. `foldsSeeded` defaults to false
    // on purpose — an old record has genuinely never been seeded, so the review it belongs to
    // folds its lockfiles once, the next time it loads a diff.
    const dir = makeDir();
    writeRaw(
      dir,
      REVIEW,
      JSON.stringify({
        version: 1,
        path: REVIEW,
        updated: new Date().toISOString(),
        readFiles: { "src/a.ts": "modified::aaa..bbb" },
        collapsedFiles: [],
        readTotal: 4,
      }),
    );
    const store = createProgressStore(dir);
    expect(await store.read(REVIEW)).toEqual({
      readFiles: { "src/a.ts": "modified::aaa..bbb" },
      collapsedFiles: [],
      foldsSeeded: false,
      readTotal: 4,
      resolvedComments: {},
    });
  });

  it("writes a mark into its own record and never into the artifact it is about", async () => {
    // The rule this store exists for, at the one field a reader might expect on the wire
    // instead: `rvw emit` owns every byte of an artifact, so marking a comment must leave
    // that file bit-identical. Asserted against real bytes rather than argued about.
    const dir = makeDir();
    const artifactDir = mkdtempSync(join(tmpdir(), "reviewer-artifact-"));
    tempDirs.push(artifactDir);
    const artifact = join(artifactDir, "app.reviewer.zip");
    const authored = `${JSON.stringify({ repo: "/repo", base: "main", head: "feature" })}\n`;
    writeFileSync(artifact, authored, "utf8");

    const store = createProgressStore(dir);
    await store.write(artifact, progress({ resolvedComments: { abc12345: {} } }));

    expect(readFileSync(artifact, "utf8")).toBe(authored);
    expect((await store.read(artifact)).resolvedComments).toEqual({ abc12345: {} });
  });

  it("reads the old three marks as discards: skipped and disagree discarded, addressed kept", async () => {
    const dir = makeDir();
    writeRaw(
      dir,
      REVIEW,
      JSON.stringify({
        version: 1,
        path: REVIEW,
        updated: new Date().toISOString(),
        readFiles: {},
        collapsedFiles: [],
        readTotal: 3,
        resolvedComments: { aaa11111: "skipped", bbb22222: "disagree", ccc33333: "addressed" },
      }),
    );
    const store = createProgressStore(dir);
    expect((await store.read(REVIEW)).resolvedComments).toEqual({ aaa11111: {}, bbb22222: {} });
  });

  it("creates its directory on first write rather than requiring one to exist", async () => {
    const dir = makeDir();
    expect(existsSync(dir)).toBe(false);
    const store = createProgressStore(dir);
    await store.write(REVIEW, progress());
    expect(existsSync(join(dir, progressFileName(REVIEW)))).toBe(true);
  });

  it("finds one record for a review whichever path through a link it is asked by", async () => {
    // A session holds the guard's real path and the listing the path through `RVW_HOME`; both
    // must reach the record either one wrote.
    const real = makeArtifact("linked.reviewer.zip");
    const link = join(mkdtempSync(join(tmpdir(), "reviewer-link-")), "rvw");
    tempDirs.push(dirname(link));
    symlinkSync(dirname(real), link);
    const linked = join(link, "linked.reviewer.zip");
    const store = createProgressStore(makeDir());

    await store.write(linked, progress({ readTotal: 5 }));
    expect((await store.read(real)).readTotal).toBe(5);
    await store.writePosted(real, {
      pullRequest: { host: "github.com", owner: "octocat", repo: "Hello-World", number: 1 },
      reviewedHead: "a".repeat(40),
      comments: {},
    });
    expect(await store.readPosted(linked)).toMatchObject({ ok: true, record: { comments: {} } });
    expect((await store.summaries([linked])).get(linked)?.tally).toEqual({ read: 2, total: 5 });
  });

  it("lands writes in the order they were asked, however long each takes to name its record", async () => {
    // Naming a record is a realpath. Here the first write's is held back until the second's has
    // answered: a write that joined its record's queue when its realpath finished would let the
    // older marks land over the newer ones.
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let asked = 0;
    const store = createProgressStore(makeDir(), async (path) => {
      asked += 1;
      if (asked === 1) {
        await held;
      }
      return path;
    });
    const older = store.write(REVIEW, progress({ readTotal: 1 }));
    const newer = store.write(REVIEW, progress({ readTotal: 2 }));
    await Promise.resolve();
    release();
    await Promise.all([older, newer]);
    expect((await store.read(REVIEW)).readTotal).toBe(2);
  });

  it("answers no progress for a review nobody has read", async () => {
    const store = createProgressStore(makeDir());
    expect(await store.read(REVIEW)).toEqual(NO_PROGRESS);
  });

  it("keys by path, so one review's progress is never another's", async () => {
    const store = createProgressStore(makeDir());
    await store.write(REVIEW, progress({ readTotal: 7 }));
    await store.write(OTHER, progress({ readFiles: {}, collapsedFiles: [], readTotal: 2 }));

    expect((await store.read(REVIEW)).readTotal).toBe(7);
    expect((await store.read(OTHER)).readTotal).toBe(2);
  });

  it("reads a damaged record as no progress, and leaves it exactly where it is", async () => {
    const dir = makeDir();
    const file = writeRaw(dir, REVIEW, "{ this is not json");
    const store = createProgressStore(dir);

    expect(await store.read(REVIEW)).toEqual(NO_PROGRESS);
    // Never deleted on a failed read: it is the only copy, and the build that can read it may
    // be the next one. Only a reader generating real progress may overwrite it.
    expect(readFileSync(file, "utf8")).toBe("{ this is not json");
  });

  it("reads a record from a format this build predates as no progress, and leaves it alone", async () => {
    const dir = makeDir();
    const file = writeRaw(
      dir,
      REVIEW,
      JSON.stringify({ version: 99, path: REVIEW, somethingNew: true }),
    );
    const store = createProgressStore(dir);

    expect(await store.read(REVIEW)).toEqual(NO_PROGRESS);
    expect(JSON.parse(readFileSync(file, "utf8"))).toMatchObject({ version: 99 });
  });

  it("a broken record costs that review's progress and no other's", async () => {
    const dir = makeDir();
    const store = createProgressStore(dir);
    await store.write(OTHER, progress({ readTotal: 4 }));
    writeRaw(dir, REVIEW, "corrupt");

    // The whole reason for one file per review: separate records fail separately.
    expect(await store.read(REVIEW)).toEqual(NO_PROGRESS);
    expect((await store.read(OTHER)).readTotal).toBe(4);
  });

  it("skips a write that would not move the marks", async () => {
    const dir = makeDir();
    const store = createProgressStore(dir);
    await store.write(REVIEW, progress());
    const first = readFileSync(join(dir, progressFileName(REVIEW)), "utf8");

    // Every session mutation — a scroll, a file selection — comes through the same write-back
    // that carries progress. Rewriting the record for each of those would have a reader
    // scrolling a long diff rewrite this file continuously.
    await store.write(REVIEW, progress());
    expect(readFileSync(join(dir, progressFileName(REVIEW)), "utf8")).toBe(first);

    // A real change still lands.
    await store.write(REVIEW, progress({ readTotal: 9 }));
    expect((await store.read(REVIEW)).readTotal).toBe(9);
  });

  it("summarizes a list, counting read files and carrying the cached denominator", async () => {
    const store = createProgressStore(makeDir());
    await store.write(REVIEW, progress());

    const summaries = await store.summaries([REVIEW, OTHER]);
    // `read` is counted from the marks rather than stored beside them, so the ratio and the
    // marks can never disagree; only the denominator is remembered.
    expect(summaries.get(REVIEW)).toEqual({ tally: { read: 2, total: 7 }, pendingDrafts: 0 });
    // A review with no record still gets an entry — an empty one, which the caller reads as
    // "not started" and renders as nothing.
    expect(summaries.get(OTHER)).toEqual({ tally: { read: 0, total: 0 }, pendingDrafts: 0 });
  });

  it("prunes records whose review is gone, and keeps the ones whose review is not", async () => {
    const dir = makeDir();
    const store = createProgressStore(dir);
    // A real file deleted out of a real directory: "gone" is only provable where the
    // directory is still there to say so, so an invented path no longer stages an orphan.
    const gone = makeArtifact("gone.reviewer.zip");
    await store.write(REVIEW, progress());
    await store.write(gone, progress());
    rmSync(gone);

    // REVIEW names a path that was never on this disk, so it survives on the fast path alone:
    // a record named live is not looked for.
    await store.prune([REVIEW]);

    expect(await store.read(REVIEW)).toEqual(progress());
    expect(await store.read(gone)).toEqual(NO_PROGRESS);
    expect(existsSync(join(dir, progressFileName(gone)))).toBe(false);
  });

  it("a pruned review that comes back is written afresh, not skipped as unchanged", async () => {
    const dir = makeDir();
    const store = createProgressStore(dir);
    const review = makeArtifact("comes-back.reviewer.zip");
    await store.write(review, progress());
    rmSync(review);
    await store.prune([]);
    // Asserted, not assumed: without a sweep having happened the rest of this proves nothing —
    // which is how this case went on passing, on an invented path, after the probe stopped
    // believing one.
    expect(existsSync(join(dir, progressFileName(review)))).toBe(false);

    // The skip-unchanged cache has to forget what it pruned, or a review whose record was
    // swept would silently never be written again in this session.
    await store.write(review, progress());
    expect(await store.read(review)).toEqual(progress());
  });

  it("keeps a record whose artifact is elsewhere on disk than the directory that was listed", async () => {
    const dir = makeDir();
    const store = createProgressStore(dir);
    const elsewhere = makeArtifact("opened-by-path.reviewer.zip");
    await store.write(elsewhere, progress());

    // What the recents listing hands over: the paths it found in ~/.rvw/reviews, which a
    // review opened by path was never among. Sweeping on that set alone is what used to cost
    // every `rvw emit --out`, every File ▸ Open Review… and every argv open its read marks.
    await store.prune([REVIEW]);

    expect(await store.read(elsewhere)).toEqual(progress());
    expect(existsSync(join(dir, progressFileName(elsewhere)))).toBe(true);
  });

  it("sweeps a record whose artifact is really gone from disk", async () => {
    const dir = makeDir();
    const store = createProgressStore(dir);
    const deleted = makeArtifact("deleted.reviewer.zip");
    await store.write(deleted, progress());
    rmSync(deleted);

    await store.prune([]);

    expect(existsSync(join(dir, progressFileName(deleted)))).toBe(false);
  });

  it("keeps a record whose artifact's whole directory is missing, as on an ejected disk", async () => {
    const dir = makeDir();
    const store = createProgressStore(dir);
    const onVolume = makeArtifact("on-a-volume.reviewer.zip");
    await store.write(onVolume, progress());
    // What ejecting a disk does on macOS: the mount point under /Volumes goes with it, so the
    // artifact answers a plain `ENOENT` — indistinguishable from deleted by errno alone.
    // Removing the artifact's whole directory is that shape without a disk. Only a parent that
    // can still be listed makes an absence a proof; this one cannot, so the read marks stay
    // for when the disk comes back.
    rmSync(dirname(onVolume), { recursive: true });

    await store.prune([]);

    expect(await store.read(onVolume)).toEqual(progress());
  });

  it("keeps a record whose artifact could not be looked for", async () => {
    const dir = makeDir();
    const store = createProgressStore(dir);
    // A path *through* a regular file is `ENOTDIR`: a failure to look that needs no chmod and
    // no volume to stage, standing for every other one — EACCES, EIO, ELOOP. This is the arm
    // the safety rests on: an `artifactIsGone` reduced to `catch { return true }` sweeps this
    // record, and until this case existed that reduction passed the whole suite.
    const unlookable = join(makeArtifact("a-file.reviewer.zip"), "child.reviewer.zip");
    await store.write(unlookable, progress());

    await store.prune([]);

    expect(await store.read(unlookable)).toEqual(progress());
  });

  it("never sweeps a record it cannot parse, however orphaned it looks", async () => {
    const dir = makeDir();
    const store = createProgressStore(dir);
    const file = writeRaw(dir, REVIEW, "{ not json");

    await store.prune([]);

    // A record this build cannot read names no artifact it can go and check, so nothing about
    // it is provable and the sweep must leave it alone — "never delete on failure" is the same
    // rule that keeps a from-the-future record readable by the build that owns it.
    expect(existsSync(file)).toBe(true);
  });

  it("pruning a directory that is not there is a no-op, not a failure", async () => {
    const store = createProgressStore(makeDir());
    await expect(store.prune([])).resolves.toBeUndefined();
  });
});

describe("the posted record (Layer C)", () => {
  const POSTED: GitHubPostRecord = {
    pullRequest: { host: "github.com", owner: "octocat", repo: "Hello-World", number: 1 },
    reviewedHead: "a".repeat(40),
    comments: {
      "9d534093": {
        reviewId: "PRR_1",
        threadId: "PRRT_1",
        commentId: "PRRC_1",
        state: "pending",
        postable: "0badc0de",
      },
    },
  };

  it("answers what other reviews posted to the same pull request at the same commit, never its own", async () => {
    const store = createProgressStore(makeDir());
    const entry = POSTED.comments["9d534093"];
    if (entry === undefined) {
      throw new Error("the fixture names one comment");
    }
    const copy = "/Users/dev/Desktop/app-main-feature.reviewer";
    const elsewhereCommit = "/Users/dev/Desktop/older.reviewer";
    const third = "/Users/dev/Desktop/third.reviewer.zip";
    await store.writePosted(REVIEW, { ...POSTED, comments: { "00000001": entry } });
    await store.writePosted(copy, { ...POSTED, comments: { "00000002": entry } });
    await store.writePosted(third, {
      ...POSTED,
      comments: { "00000002": { ...entry, state: "submitted" } },
    });
    await store.writePosted(elsewhereCommit, {
      ...POSTED,
      reviewedHead: "b".repeat(40),
      comments: { "00000003": entry },
    });

    expect(await store.postedElsewhere(REVIEW, POSTED.pullRequest, POSTED.reviewedHead)).toEqual({
      "00000002": { ...entry, state: "submitted" },
    });
  });

  it(
    "finds a copy's submitted comment behind more than a thousand other records",
    async () => {
      const dir = makeDir();
      const store = createProgressStore(dir);
      const entry = POSTED.comments["9d534093"];
      if (entry === undefined) {
        throw new Error("the fixture names one comment");
      }
      // A copy whose record sorts after every filler below: the scan once read only the first
      // thousand names, so this is the copy it never saw.
      const copy = Array.from(
        { length: 64 },
        (_, n) => `/Users/dev/Desktop/copy-${n}.reviewer`,
      ).find((path) => progressFileName(path).startsWith("f"));
      if (copy === undefined) {
        throw new Error("one of 64 hashes starts with f");
      }
      await store.writePosted(copy, {
        ...POSTED,
        comments: { "00000002": { ...entry, state: "submitted" } },
      });
      const filler = {
        version: 1,
        path: "/Users/dev/.rvw/reviews/elsewhere.reviewer",
        updated: "2026-01-01T00:00:00.000Z",
        ...progress(),
        github: { ...POSTED, pullRequest: { ...POSTED.pullRequest, number: 2 } },
      };
      for (let n = 0; n < 1500; n += 1) {
        writeFileSync(join(dir, `0${String(n).padStart(31, "0")}.json`), JSON.stringify(filler));
      }

      expect(await store.postedElsewhere(REVIEW, POSTED.pullRequest, POSTED.reviewedHead)).toEqual({
        "00000002": { ...entry, state: "submitted" },
      });
    },
    THOUSANDS_MS,
  );

  it("a zip posted from and then deleted still tells the folder made from it what it posted", async () => {
    const dir = makeDir();
    const store = createProgressStore(dir);
    const entry = POSTED.comments["9d534093"];
    if (entry === undefined) {
      throw new Error("the fixture names one comment");
    }
    // Finder's flow: post all from the zip, submit on GitHub, let Archive Utility make the folder,
    // trash the zip; the next Recent Reviews listing sweeps.
    const zip = makeArtifact("change.reviewer.zip");
    const folder = join(dirname(zip), "change.reviewer");
    mkdirSync(folder);
    const submitted = { ...entry, state: "submitted" as const };
    await store.writePosted(zip, { ...POSTED, comments: { "9d534093": submitted } });
    rmSync(zip);

    await store.prune([]);

    expect(await store.postedElsewhere(folder, POSTED.pullRequest, POSTED.reviewedHead)).toEqual({
      "9d534093": submitted,
    });
  });

  it("the sweep keeps a gone review's posting record it cannot parse, and drops an empty one", async () => {
    const dir = makeDir();
    const store = createProgressStore(dir);
    const unparsed = makeArtifact("future.reviewer.zip");
    const empty = makeArtifact("nothing-posted.reviewer.zip");
    const record = {
      version: 1,
      updated: "2026-01-01T00:00:00.000Z",
      ...progress(),
    };
    const unparsedFile = writeRaw(
      dir,
      unparsed,
      JSON.stringify({ ...record, path: unparsed, github: { shape: "from a later build" } }),
    );
    await store.writePosted(empty, { ...POSTED, comments: {} });
    rmSync(unparsed);
    rmSync(empty);

    await store.prune([]);

    expect(existsSync(unparsedFile)).toBe(true);
    expect(existsSync(join(dir, progressFileName(empty)))).toBe(false);
  });

  it("counts the drafts still pending on GitHub for the recents row, not the submitted ones", async () => {
    const store = createProgressStore(makeDir());
    const entry = POSTED.comments["9d534093"];
    if (entry === undefined) {
      throw new Error("the fixture names one comment");
    }
    const mixed: GitHubPostRecord = {
      ...POSTED,
      comments: {
        "00000001": entry,
        "00000002": entry,
        "00000003": { ...entry, state: "submitted" },
      },
    };
    expect(pendingDraftCount(mixed)).toBe(2);
    expect(pendingDraftCount(null)).toBe(0);

    await store.writePosted(REVIEW, mixed);
    expect((await store.summaries([REVIEW])).get(REVIEW)?.pendingDrafts).toBe(2);
  });

  it("keeps the marks when the poster writes, and the posted record when the session mirrors", async () => {
    const dir = makeDir();
    const store = createProgressStore(dir);
    await store.write(REVIEW, progress());
    expect(await store.writePosted(REVIEW, POSTED)).toBe(true);
    expect(await store.read(REVIEW)).toEqual(progress());
    // A write-back that moved the marks, from a renderer that knows nothing of what was posted.
    await store.write(REVIEW, progress({ readTotal: 9 }));
    expect(await store.readPosted(REVIEW)).toEqual({ ok: true, record: POSTED });
    expect((await store.read(REVIEW)).readTotal).toBe(9);
  });

  it("never loses either half to two writers at once", async () => {
    const dir = makeDir();
    const store = createProgressStore(dir);
    await Promise.all([
      store.write(REVIEW, progress({ readTotal: 3 })),
      store.writePosted(REVIEW, POSTED),
      store.write(REVIEW, progress({ readTotal: 4 })),
    ]);
    expect(await store.readPosted(REVIEW)).toEqual({ ok: true, record: POSTED });
    expect((await store.read(REVIEW)).readTotal).toBe(4);
  });

  it("writes a posted record for a review nobody has read yet", async () => {
    const store = createProgressStore(makeDir());
    await store.writePosted(REVIEW, POSTED);
    expect(await store.readPosted(REVIEW)).toEqual({ ok: true, record: POSTED });
    expect(await store.read(REVIEW)).toEqual(NO_PROGRESS);
  });

  it("reads an entry written before comment addresses were kept, and drops only a foreign address", async () => {
    const dir = makeDir();
    const url = "https://github.com/octocat/Hello-World/pull/1#discussion_r1";
    const entry = {
      reviewId: "PRR_1",
      threadId: "PRRT_1",
      commentId: "PRRC_1",
      state: "pending",
      postable: "0badc0de",
    };
    writeRaw(
      dir,
      REVIEW,
      JSON.stringify({
        version: 1,
        path: REVIEW,
        updated: "2026-10-03T00:00:00.000Z",
        ...progress(),
        github: {
          ...POSTED,
          comments: {
            "00000001": entry,
            "00000002": { ...entry, url },
            "00000003": { ...entry, url: "https://example.com/phish" },
          },
        },
      }),
    );
    expect(await createProgressStore(dir).readPosted(REVIEW)).toEqual({
      ok: true,
      record: {
        ...POSTED,
        comments: {
          "00000001": entry,
          "00000002": { ...entry, url },
          "00000003": entry,
        },
      },
    });
  });

  it("a damaged posted record costs the marks nothing, reads as unreadable, and is never overwritten", async () => {
    const dir = makeDir();
    const damaged = { pullRequest: "not one", comments: 7 };
    const file = writeRaw(
      dir,
      REVIEW,
      JSON.stringify({
        version: 1,
        path: REVIEW,
        updated: "2026-10-03T00:00:00.000Z",
        ...progress(),
        github: damaged,
      }),
    );
    const store = createProgressStore(dir);
    expect(await store.read(REVIEW)).toEqual(progress());
    expect(await store.readPosted(REVIEW)).toEqual({ ok: false });
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await store.writePosted(REVIEW, POSTED)).toBe(false);
    // The session mirror carries the damaged value through untouched, too.
    await store.write(REVIEW, progress({ readTotal: 11 }));
    const onDisk = JSON.parse(readFileSync(file, "utf8")) as { github: unknown; readTotal: number };
    expect(onDisk.github).toEqual(damaged);
    expect(onDisk.readTotal).toBe(11);
  });

  it("never replaces a record it cannot read at all with one that lost it", async () => {
    const dir = makeDir();
    const bytes = JSON.stringify({ version: 2, path: REVIEW, fromTheFuture: true });
    const file = writeRaw(dir, REVIEW, bytes);
    vi.spyOn(console, "error").mockImplementation(() => {});
    const store = createProgressStore(dir);
    expect(await store.readPosted(REVIEW)).toEqual({ ok: false });
    expect(await store.writePosted(REVIEW, POSTED)).toBe(false);
    expect(readFileSync(file, "utf8")).toBe(bytes);
  });
});

/** Writing 1,500 records and scanning them: 1.3 s inside a full run, against the default 5 s. */
const THOUSANDS_MS = 30_000;
