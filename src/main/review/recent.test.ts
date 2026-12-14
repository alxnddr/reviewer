import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { GitHubPostRecord } from "../../shared/github-posting";
import { parseArtifactTolerantly, ReviewArtifact } from "../../shared/review";
import { filesOfArtifact } from "../../shared/review-files/write";
import {
  sealedFiles,
  writeReviewFolder,
  writeReviewZip,
} from "../../shared/node/review-store/write";
import { NO_PROGRESS } from "../../shared/review-progress";
import { reviewsDir } from "../../shared/node/reviews-dir";
import { createProgressStore, type ProgressStore } from "./progress";
import {
  createRecentReads,
  listRecentReviews,
  RECENT_MAX,
  summarizeArtifact,
  type LocalFacts,
  type RecentSources,
} from "./recent";

// The picker's data source, against real directories. The interesting cases here are all the
// ones a reviews folder acquires by being a folder on someone's disk rather than a database:
// files that are not artifacts, files that vanish, files that are too big to read, a folder
// that is not there at all — none of which may take the list down or, worse, quietly report
// the same "no reviews yet" a fresh install shows.

let tempDirs: string[] = [];

/** A throwaway RVW_HOME. The list is asked for through `reviewsDir`, so pointing the env at a
 * temp root proves the app looks exactly where the CLI writes rather than proving a path this
 * test made up. */
function makeHome(): { home: string; env: NodeJS.ProcessEnv; dir: string } {
  const home = mkdtempSync(join(tmpdir(), "reviewer-recent-"));
  tempDirs.push(home);
  const env = { RVW_HOME: join(home, "rvw") } as NodeJS.ProcessEnv;
  const dir = reviewsDir(env, home);
  mkdirSync(dir, { recursive: true });
  return { home, env, dir };
}

/** A real progress store, in its own corner of the same temp home — the app keeps this
 * directory well away from the artifacts (it is userData, not `~/.rvw/reviews`), and these
 * tests keep the same separation so nothing here can accidentally list its own bookkeeping as
 * a review. Real rather than a stub: the listing is the only caller that reads records in
 * bulk, so it should be reading them the way the app does. */
function progressIn(home: string): ProgressStore {
  return createProgressStore(join(home, "progress"));
}

/** Where these tests put Review Pull Request…'s worktrees directory — inside the temp home, and
 * not made unless a test makes it, which is the state of a machine that never used the dialog. */
function worktreesIn(home: string): string {
  return join(home, "worktrees");
}

function sourcesIn(home: string): RecentSources {
  return {
    progress: progressIn(home),
    worktreesDir: worktreesIn(home),
    recentReads: createRecentReads(),
  };
}

/** No worktrees directory and no drafts: what an artifact's row knows from the artifact alone. */
const NO_LOCAL: LocalFacts = { worktreesRoot: null, pending: 0 };

afterEach(() => {
  for (const dir of tempDirs) {
    rmSync(dir, { recursive: true, force: true });
  }
  tempDirs = [];
});

function artifact(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    repo: "/work/my-repo",
    base: "main",
    head: "feature",
    overview: { title: "The change", body: "why it is shaped this way" },
    comments: [{ file: "a.ts", side: "additions", startLine: 1, endLine: 1, body: "here" }],
    layers: [
      { label: "One", ranges: [{ file: "a.ts", side: "additions", startLine: 1, endLine: 1 }] },
    ],
    ...overrides,
  });
}

/** A posting record holding one draft still pending on GitHub. */
const PENDING_ONE: GitHubPostRecord = {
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

/** Write an artifact with a stated mtime, so ordering is asserted against a fact rather than
 * against how fast the test happened to run. */
function write(dir: string, name: string, content: string, secondsAgo = 0): string {
  const path = join(dir, name);
  writeFileSync(path, content);
  const when = new Date(Date.now() - secondsAgo * 1000);
  utimesSync(path, when, when);
  return path;
}

/** An artifact's text, read as the open reads a `.reviewer.json`, then summarized. */
function summarized(text: string, local: LocalFacts): ReturnType<typeof summarizeArtifact> | null {
  const parsed = parseArtifactTolerantly(text);
  return parsed.ok ? summarizeArtifact(parsed.artifact, local) : null;
}

/** `text` written as `rvw emit` writes a sealed folder or zip, every entry dated `secondsAgo`
 * (and the folder itself `folderSecondsAgo`, when it differs: Finder and the shell leave a
 * folder's own mtime behind an in-place edit). */
async function writeSealed(
  dir: string,
  name: string,
  text: string,
  secondsAgo: number,
  folderSecondsAgo = secondsAgo,
): Promise<string> {
  const sealed = sealedFiles(filesOfArtifact(ReviewArtifact.parse(JSON.parse(text))));
  if (!sealed.ok) {
    throw new Error("the fixture did not seal");
  }
  const path = join(dir, name);
  const files = new Map(sealed.files);
  const written = name.endsWith(".zip")
    ? await writeReviewZip(path, files)
    : await writeReviewFolder(path, files);
  if (!written.ok) {
    throw new Error(`the fixture was not written: ${written.code}`);
  }
  const at = (seconds: number): Date => new Date(Date.now() - seconds * 1000);
  if (!name.endsWith(".zip")) {
    for (const entry of files.keys()) {
      utimesSync(join(path, entry), at(secondsAgo), at(secondsAgo));
    }
    for (const folder of ["layers", "findings"]) {
      utimesSync(join(path, folder), at(folderSecondsAgo), at(folderSecondsAgo));
    }
  }
  utimesSync(path, at(folderSecondsAgo), at(folderSecondsAgo));
  return path;
}

describe("summarizeArtifact", () => {
  it("reads the handful of facts a row shows, counting nested layers as layers", () => {
    const summary = summarized(
      artifact({
        layers: [
          {
            label: "Rollup",
            children: [
              {
                label: "Leaf",
                ranges: [{ file: "a.ts", side: "additions", startLine: 1, endLine: 1 }],
              },
            ],
          },
        ],
      }),
      NO_LOCAL,
    );
    expect(summary).toEqual({
      repoPath: "/work/my-repo",
      repoName: "my-repo",
      base: "main",
      head: "feature",
      title: "The change",
      comments: 1,
      blocking: 0,
      // The parent and its child: a reader comparing rows means sections, not top-level ones.
      layers: 2,
      portable: false,
      // The fixture overview states none, and a row says so rather than guessing at one.
      verdict: null,
      pr: null,
      pending: 0,
      // Written before `reviewedHead` was: no commit to say it read.
      reviewedHead: null,
    });
  });

  it("says which commit the review read, from the artifact's reviewedHead", () => {
    const sha = "7044a8a032e85b6ab611033b2ac8af7ce85805b2";
    expect(summarized(artifact({ reviewedHead: sha }), NO_LOCAL)?.reviewedHead).toBe(sha);
  });

  it("names the artifact's pull request, else the worktree's, and carries the pending drafts", () => {
    const named = { host: "github.com", owner: "acme", repo: "widget", number: 482 } as const;
    const local: LocalFacts = { worktreesRoot: "/data/worktrees", pending: 3 };
    const inWorktree = artifact({ repo: "/data/worktrees/acme/widget-12" });

    expect(summarized(artifact({ pr: named }), local)).toMatchObject({
      pr: named,
      pending: 3,
    });
    expect(summarized(inWorktree, local)?.pr).toEqual({ ...named, number: 12 });
    expect(
      summarized(artifact({ repo: "/data/worktrees/acme/widget-12", pr: named }), local)?.pr,
    ).toEqual(named);
    expect(summarized(inWorktree, NO_LOCAL)?.pr).toBeNull();
    expect(summarized(artifact(), local)?.pr).toBeNull();
  });

  it("has no title for an artifact that carries no overview, rather than inventing one", () => {
    expect(summarized(artifact({ overview: undefined }), NO_LOCAL)?.title).toBeNull();
  });

  it("carries the author's verdict onto the row, and null when the doc states none", () => {
    // The one judgement on a picker row: a reader choosing between waiting reviews reads it
    // before opening any of them, so it has to survive the peek and not just the open.
    const decided = artifact({
      overview: { title: "The change", body: "why", verdict: "blocked" },
    });
    expect(summarized(decided, NO_LOCAL)?.verdict).toBe("blocked");
    expect(summarized(artifact(), NO_LOCAL)?.verdict).toBeNull();
    expect(summarized(artifact({ overview: undefined }), NO_LOCAL)?.verdict).toBeNull();
  });

  it("calls an artifact portable exactly when it carries a diff of its own", () => {
    expect(summarized(artifact({ patch: "diff --git a/a b/a\n" }), NO_LOCAL)?.portable).toBe(true);
    expect(summarized(artifact(), NO_LOCAL)?.portable).toBe(false);
  });

  it("lists a file another build of rvw wrote, as the open path reads it", () => {
    // The guided build's layer `focus`: the open path drops it and opens the review, so the
    // row is a row like any other rather than "not a readable review".
    const guided = artifact({
      layers: [
        {
          label: "One",
          ranges: [{ file: "a.ts", side: "additions", startLine: 1, endLine: 1 }],
          focus: { file: "a.ts", side: "additions", startLine: 1, endLine: 1 },
        },
      ],
    });

    expect(summarized(guided, NO_LOCAL)).toMatchObject({ title: "The change", layers: 1 });
  });
});

describe("listRecentReviews", () => {
  it("lists the directory newest first, with each artifact's own facts", async () => {
    const { env, home, dir } = makeHome();
    write(dir, "old.reviewer.json", artifact({ overview: { title: "Older", body: "b" } }), 600);
    write(dir, "new.reviewer.json", artifact({ overview: { title: "Newer", body: "b" } }), 10);

    const result = await listRecentReviews(sourcesIn(home), env, home);
    expect(result.dir).toBe(dir);
    expect(result.unreadable).toBe(false);
    expect(result.truncated).toBe(0);
    expect(result.reviews.map((review) => review.summary?.title)).toEqual(["Newer", "Older"]);
    expect(result.reviews[0]?.path).toBe(join(dir, "new.reviewer.json"));
    expect(Date.parse(result.reviews[0]?.modified ?? "")).not.toBeNaN();
  });

  it("ignores everything in the folder that is not a .reviewer.json", async () => {
    const { env, home, dir } = makeHome();
    write(dir, "real.reviewer.json", artifact());
    write(dir, "notes.json", artifact());
    write(dir, "README.md", "# hello");
    mkdirSync(join(dir, "nested.reviewer.json"));

    const result = await listRecentReviews(sourcesIn(home), env, home);
    expect(result.reviews.map((review) => review.path)).toEqual([join(dir, "real.reviewer.json")]);
  });

  it("lists a review the open would refuse as unreadable, the same parse the open runs", async () => {
    // A relative repo path fails `RepoPath` in the open's own read, so the row says the file
    // will not open rather than promising a review the click then refuses.
    const { env, home, dir } = makeHome();
    write(dir, "relative.reviewer.json", artifact({ repo: "relative/path" }));

    const result = await listRecentReviews(sourcesIn(home), env, home);
    expect(result.reviews.map((review) => review.summary)).toEqual([null]);
  });

  it("lists a file that is named like an artifact and is not one, marked unreadable", async () => {
    // Hiding it would be the worse failure: a reader who knows they emitted a review and
    // cannot find it here has no way to learn that the file is broken.
    const { env, home, dir } = makeHome();
    write(dir, "broken.reviewer.json", "}{ truncated mid-write");

    const result = await listRecentReviews(sourcesIn(home), env, home);
    expect(result.reviews).toHaveLength(1);
    expect(result.reviews[0]?.summary).toBeNull();
    expect(result.reviews[0]?.path).toBe(join(dir, "broken.reviewer.json"));
  });

  it("follows a symlinked artifact, which is a real way to keep a review around", async () => {
    const { env, home, dir } = makeHome();
    const target = write(dir, "target.reviewer.json", artifact(), 5);
    symlinkSync(target, join(dir, "link.reviewer.json"));

    const result = await listRecentReviews(sourcesIn(home), env, home);
    expect(result.reviews).toHaveLength(2);
    expect(result.reviews.every((review) => review.summary !== null)).toBe(true);
  });

  it("answers with an empty list — not a fault — when the directory has never been created", async () => {
    const home = mkdtempSync(join(tmpdir(), "reviewer-recent-none-"));
    tempDirs.push(home);
    const env = { RVW_HOME: join(home, "rvw") } as NodeJS.ProcessEnv;

    const result = await listRecentReviews(sourcesIn(home), env, home);
    expect(result.reviews).toEqual([]);
    // The distinction the empty state reads: nothing here yet, versus something is wrong.
    expect(result.unreadable).toBe(false);
    expect(result.dir).toBe(reviewsDir(env, home));
  });

  it("says so when the directory is there and will not open", async () => {
    const { env, home, dir } = makeHome();
    // A file where the directory should be: `readdir` fails with ENOTDIR, which is not the
    // ENOENT that means "never emitted" and must not be reported as it.
    rmSync(dir, { recursive: true, force: true });
    writeFileSync(dir, "not a directory");

    const result = await listRecentReviews(sourcesIn(home), env, home);
    expect(result.reviews).toEqual([]);
    expect(result.unreadable).toBe(true);
  });

  it("carries each artifact's progress, and nothing for a review nobody has started", async () => {
    const { env, home, dir } = makeHome();
    write(
      dir,
      "started.reviewer.json",
      artifact({ overview: { title: "Started", body: "b" } }),
      10,
    );
    write(dir, "fresh.reviewer.json", artifact({ overview: { title: "Fresh", body: "b" } }), 20);
    const progress = progressIn(home);
    await progress.write(join(dir, "started.reviewer.json"), {
      readFiles: { "src/a.ts": "modified::aaa..bbb", "src/b.ts": "added::..ccc" },
      collapsedFiles: [],
      foldsSeeded: false,
      readTotal: 9,
      resolvedComments: {},
    });

    const result = await listRecentReviews(
      { progress, worktreesDir: worktreesIn(home), recentReads: createRecentReads() },
      env,
      home,
    );
    const byTitle = new Map(result.reviews.map((review) => [review.summary?.title, review]));
    expect(byTitle.get("Started")?.progress).toEqual({ read: 2, total: 9 });
    // Null rather than a zeroed ratio: a row for a review nobody has opened draws no glyph,
    // and saying so once here keeps both surfaces that render a row from deciding separately.
    expect(byTitle.get("Fresh")?.progress).toBeNull();
  });

  it("finds a review's progress and drafts when the directory is reached through a link", async () => {
    // `RVW_HOME` a link to a real directory. The guard opens an artifact by its real path, and
    // the session's marks and the poster's record are written under that one (`ipc.ts`,
    // `github/posting.ts`); the listing names the artifact through the link.
    const { home } = makeHome();
    const real = join(home, "real-rvw");
    mkdirSync(join(real, "reviews"), { recursive: true });
    const env = { RVW_HOME: join(home, "linked-rvw") } as NodeJS.ProcessEnv;
    symlinkSync(real, join(home, "linked-rvw"));
    const listed = write(reviewsDir(env, home), "started.reviewer.json", artifact(), 10);
    const opened = realpathSync(listed);
    expect(opened).not.toBe(listed);
    const progress = progressIn(home);
    await progress.write(opened, {
      readFiles: { "src/a.ts": "modified::aaa..bbb" },
      collapsedFiles: [],
      foldsSeeded: false,
      readTotal: 4,
      resolvedComments: {},
    });
    await progress.writePosted(opened, PENDING_ONE);

    const result = await listRecentReviews(
      { progress, worktreesDir: worktreesIn(home), recentReads: createRecentReads() },
      env,
      home,
    );
    expect(result.reviews[0]?.progress).toEqual({ read: 1, total: 4 });
    expect(result.reviews[0]?.summary?.pending).toBe(1);
  });

  it("keeps the progress of a review reached through a link when it sweeps", async () => {
    const { home } = makeHome();
    const real = join(home, "real-rvw");
    mkdirSync(join(real, "reviews"), { recursive: true });
    const env = { RVW_HOME: join(home, "linked-rvw") } as NodeJS.ProcessEnv;
    symlinkSync(real, join(home, "linked-rvw"));
    const listed = write(reviewsDir(env, home), "kept.reviewer.json", artifact(), 10);
    const opened = realpathSync(listed);
    const store = progressIn(home);
    await store.write(opened, {
      readFiles: { "a.ts": "s" },
      collapsedFiles: [],
      foldsSeeded: false,
      readTotal: 2,
      resolvedComments: {},
    });
    // The sweep is fire-and-forget; held here so the test reads after it, not during.
    let swept: Promise<void> = Promise.resolve();
    const progress: ProgressStore = {
      ...store,
      prune: (live) => {
        swept = store.prune(live);
        return swept;
      },
    };

    await listRecentReviews(
      { progress, worktreesDir: worktreesIn(home), recentReads: createRecentReads() },
      env,
      home,
    );
    await swept;

    expect((await store.read(opened)).readTotal).toBe(2);
  });

  it("sweeps progress for a review that is no longer in the directory", async () => {
    const { env, home, dir } = makeHome();
    write(dir, "kept.reviewer.json", artifact(), 10);
    const progress = progressIn(home);
    const gone = join(dir, "deleted.reviewer.json");
    await progress.write(gone, {
      readFiles: { "a.ts": "s" },
      collapsedFiles: [],
      foldsSeeded: false,
      readTotal: 1,
      resolvedComments: {},
    });
    await progress.write(join(dir, "kept.reviewer.json"), {
      readFiles: { "a.ts": "s" },
      collapsedFiles: [],
      foldsSeeded: false,
      readTotal: 1,
      resolvedComments: {},
    });

    await listRecentReviews(
      { progress, worktreesDir: worktreesIn(home), recentReads: createRecentReads() },
      env,
      home,
    );

    // The listing is the one pass that knows the whole artifact directory, so it is the one
    // place an orphan can be recognized. Fire-and-forget, hence the poll rather than an await.
    await vi.waitFor(async () => {
      expect(await progress.read(gone)).toEqual(NO_PROGRESS);
    });
    expect((await progress.read(join(dir, "kept.reviewer.json"))).readTotal).toBe(1);
  });

  it("keeps progress for a review pushed past the cap — it is still on disk", async () => {
    const { env, home, dir } = makeHome();
    for (let index = 0; index < RECENT_MAX + 1; index++) {
      write(dir, `r${index}.reviewer.json`, artifact(), index * 60);
    }
    const progress = progressIn(home);
    const dropped = join(dir, `r${RECENT_MAX}.reviewer.json`);
    await progress.write(dropped, {
      readFiles: { "a.ts": "s" },
      collapsedFiles: [],
      foldsSeeded: false,
      readTotal: 3,
      resolvedComments: {},
    });

    const result = await listRecentReviews(
      { progress, worktreesDir: worktreesIn(home), recentReads: createRecentReads() },
      env,
      home,
    );
    expect(result.truncated).toBe(1);

    // The sweep runs over every artifact found, not the capped page: sweeping a review's
    // progress because the list happened to be long would be silent data loss.
    await vi.waitFor(async () => {
      expect((await progress.read(dropped)).readTotal).toBe(3);
    });
  });

  it("lists a .reviewer folder and a .reviewer.zip beside a .reviewer.json, each read whole", async () => {
    const { env, home, dir } = makeHome();
    write(dir, "c.reviewer.json", artifact({ overview: { title: "Json", body: "b" } }), 30);
    await writeSealed(
      dir,
      "b.reviewer.zip",
      artifact({ overview: { title: "Zip", body: "b" } }),
      20,
    );
    await writeSealed(
      dir,
      "a.reviewer",
      artifact({ overview: { title: "Folder", body: "b" } }),
      10,
    );

    const result = await listRecentReviews(sourcesIn(home), env, home);
    expect(result.reviews.map((review) => [review.path, review.summary?.title])).toEqual([
      [join(dir, "a.reviewer"), "Folder"],
      [join(dir, "b.reviewer.zip"), "Zip"],
      [join(dir, "c.reviewer.json"), "Json"],
    ]);
  });

  it("dates a folder by its newest entry, not by the folder's own mtime", async () => {
    // Editing `review.md` in place leaves the folder's own mtime where it was; the row moves up
    // because the read sees the newer file.
    const { env, home, dir } = makeHome();
    write(dir, "middle.reviewer.json", artifact(), 300);
    await writeSealed(dir, "edited.reviewer", artifact(), 10, 600);

    const result = await listRecentReviews(sourcesIn(home), env, home);
    expect(result.reviews.map((review) => review.path)).toEqual([
      join(dir, "edited.reviewer"),
      join(dir, "middle.reviewer.json"),
    ]);
  });

  it("lists a folder review the open would refuse as unreadable, rather than hiding it", async () => {
    const { env, home, dir } = makeHome();
    const path = await writeSealed(dir, "broken.reviewer", artifact(), 10);
    writeFileSync(join(path, "review.md"), "no front matter\n");

    const result = await listRecentReviews(sourcesIn(home), env, home);
    expect(result.reviews.map((review) => [review.path, review.summary])).toEqual([[path, null]]);
  });

  it("caps the list at the newest RECENT_MAX and reports what it dropped", async () => {
    const { env, home, dir } = makeHome();
    const count = RECENT_MAX + 3;
    for (let index = 0; index < count; index++) {
      // Oldest last: index 0 is the newest, so the three dropped must be the final three.
      write(dir, `r${index}.reviewer.json`, artifact(), index * 60);
    }

    const result = await listRecentReviews(sourcesIn(home), env, home);
    expect(result.reviews).toHaveLength(RECENT_MAX);
    expect(result.truncated).toBe(3);
    // Sorted over the whole directory and *then* capped: the newest is still first, which
    // would not hold if the cap were applied to whatever `readdir` returned first.
    expect(result.reviews[0]?.path).toBe(join(dir, "r0.reviewer.json"));
    expect(result.reviews.map((review) => review.path)).not.toContain(
      join(dir, `r${count - 1}.reviewer.json`),
    );
  });
});

describe("what the listing keeps between refreshes", () => {
  it("does not read an unchanged zip again, and reads it once it changes", async () => {
    const { env, home, dir } = makeHome();
    const sources = sourcesIn(home);
    const path = await writeSealed(
      dir,
      "kept.reviewer.zip",
      artifact({ overview: { title: "Kept", body: "b" } }),
      20,
    );
    const titles = async (): Promise<(string | null | undefined)[]> =>
      (await listRecentReviews(sources, env, home)).reviews.map((review) => review.summary?.title);
    expect(await titles()).toEqual(["Kept"]);

    // Same real path, size and mtime, other bytes: nothing a stamp can see moved, so the row is
    // what the first read found. Only a read could tell, and reading is the cost being saved.
    const before = statSync(path);
    writeFileSync(path, new Uint8Array(before.size));
    utimesSync(path, before.atime, before.mtime);
    expect(await titles()).toEqual(["Kept"]);

    const later = new Date(before.mtimeMs + 1000);
    utimesSync(path, later, later);
    expect(await titles()).toEqual([undefined]);
  });

  it("reads a folder again once a file inside it is edited, though the folder's own mtime stays", async () => {
    const { env, home, dir } = makeHome();
    const sources = sourcesIn(home);
    const path = await writeSealed(
      dir,
      "edited.reviewer",
      artifact({ overview: { title: "Before", body: "b" } }),
      20,
    );
    const titles = async (): Promise<(string | null | undefined)[]> =>
      (await listRecentReviews(sources, env, home)).reviews.map((review) => review.summary?.title);
    expect(await titles()).toEqual(["Before"]);

    const folderTime = statSync(path).mtime;
    const reviewMd = join(path, "review.md");
    writeFileSync(reviewMd, readFileSync(reviewMd, "utf8").replace("Before", "After, edited"));
    utimesSync(path, folderTime, folderTime);
    expect(await titles()).toEqual(["After, edited"]);
  });

  it("keeps a refusal like a summary, and forgets a path the directory no longer lists", async () => {
    const { env, home, dir } = makeHome();
    const sources = sourcesIn(home);
    const path = write(dir, "broken.reviewer.zip", "not a zip", 10);

    const first = await listRecentReviews(sources, env, home);
    expect(first.reviews.map((review) => review.summary)).toEqual([null]);
    expect([...sources.recentReads.keys()]).toEqual([path]);

    rmSync(path);
    await listRecentReviews(sources, env, home);
    expect(sources.recentReads.size).toBe(0);
  });
});
