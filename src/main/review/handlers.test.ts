import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { sealedFiles } from "../../shared/node/review-store/write";
import { zipReview } from "../../shared/node/review-store/zip";
import { ReviewArtifact, reviewOriginFor, type ImportedReview } from "../../shared/review";
import { filesOfArtifact } from "../../shared/review-files/write";
import { NO_PROGRESS } from "../../shared/review-progress";
import type { Session } from "../../shared/session";
import { getDiff } from "../git/ops";
import { createGitRunner } from "../git/runner";
import { createSessionStore, type SessionStore } from "../sessions";
import type { ReviewOpenRequest } from "./guard";
import type { ReviewOpenDeps } from "./handlers";
import type { ProgressStore } from "./progress";
import { createRecentReads } from "./recent";
import type { RepoRelocations } from "./relocations";
import { repinReviewSessions } from "./source";

vi.mock("electron", () => ({
  BrowserWindow: { getFocusedWindow: (): null => null },
  dialog: { showOpenDialog: vi.fn() },
}));

const { dialog } = await import("electron");
const { openReviewFromPath, importReviewSessionFromArg, locateReviewRepo } =
  await import("./handlers");

const FIXTURE_ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_SYSTEM: "/dev/null",
  GIT_AUTHOR_NAME: "Fixture",
  GIT_AUTHOR_EMAIL: "fixture@example.com",
  GIT_COMMITTER_NAME: "Fixture",
  GIT_COMMITTER_EMAIL: "fixture@example.com",
};

const runner = createGitRunner();

let root: string;
let repo: string;
let stranger: string;
let secrets: string;
let base: string;
let head: string;
let patch: string;

const BOX_REPO = "/home/box/src/app";
const MISSING_SHA = "c".repeat(40);

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, env: FIXTURE_ENV, encoding: "utf8" }).trim();
}

function initRepo(path: string, contents: string): void {
  mkdirSync(join(path, "src"), { recursive: true });
  git(path, "init", "-b", "main");
  writeFileSync(join(path, "src", "a.ts"), contents);
  git(path, "add", ".");
  git(path, "commit", "-m", "add a");
}

beforeAll(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "reviewer-handlers-")));

  repo = join(root, "app");
  initRepo(repo, "export const a = 1;\n");
  base = git(repo, "rev-parse", "HEAD");
  writeFileSync(join(repo, "src", "a.ts"), "export const a = 2;\n");
  git(repo, "commit", "-am", "change a");
  head = git(repo, "rev-parse", "HEAD");
  const derived = await getDiff(runner, repo, { kind: "reviewRefs", base, head });
  if (!derived.ok || derived.value.patch.length === 0) {
    throw new Error("the fixture's own diff could not be taken");
  }
  patch = derived.value.patch;

  stranger = join(root, "stranger");
  initRepo(stranger, "export const b = 1;\n");

  secrets = join(root, "secrets");
  mkdirSync(secrets);
  writeFileSync(join(secrets, "id_rsa"), "PRIVATE KEY\n");
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

let reviewFiles: string[] = [];

afterEach(() => {
  for (const path of reviewFiles) {
    rmSync(path, { force: true });
  }
  reviewFiles = [];
  vi.mocked(dialog.showOpenDialog).mockReset();
});

const CREATED_ID = "33333333-3333-4333-8333-333333333333";
const OPEN_ID = "44444444-4444-4444-8444-444444444444";

function artifactFor(repoPath: string, extra: Record<string, unknown> = {}): string {
  return JSON.stringify({
    repo: repoPath,
    base,
    head,
    comments: [{ file: "src/a.ts", side: "additions", startLine: 1, endLine: 1, body: "hi" }],
    layers: [],
    ...extra,
  });
}

type Opened = Parameters<SessionStore["createFromReview"]>[1];

function spyStore(initial: readonly Session[] = []): {
  store: SessionStore;
  createFromReview: ReturnType<typeof vi.fn<SessionStore["createFromReview"]>>;
  update: ReturnType<typeof vi.fn<SessionStore["update"]>>;
} {
  let sessions = [...initial];
  const createFromReview = vi.fn((review: ImportedReview, opened: Opened): Session => {
    const session: Session = {
      id: CREATED_ID,
      source: { kind: "local", repo: opened.repo },
      base: null,
      head: null,
      commitSelection: null,
      selectedFilePath: null,
      scrollTop: 0,
      comments: review.comments,
      layers: review.layers,
      overview: review.overview,
      reviewDiff: opened.reviewDiff,
      reviewSubrange: null,
      reviewOrigin: reviewOriginFor(review, opened.worktreePullRequest),
      reviewPath: opened.path,
      ...opened.progress,
    };
    sessions = [...sessions, session];
    return session;
  });
  const update = vi.fn((session: Session): void => {
    sessions = sessions.map((existing) => (existing.id === session.id ? session : existing));
  });
  const store: SessionStore = {
    list: () => ({ sessions, activeSessionId: null }),
    create: vi.fn(),
    createFromReview,
    findByReviewPath: (path) => sessions.find((session) => session.reviewPath === path) ?? null,
    update,
    delete: vi.fn(),
    setActive: vi.fn(),
    reorder: vi.fn(),
    flush: vi.fn(),
  };
  return { store, createFromReview, update };
}

function emptyProgress(): ProgressStore {
  return {
    read: () => Promise.resolve(NO_PROGRESS),
    write: () => Promise.resolve(),
    summaries: () => Promise.resolve(new Map()),
    prune: () => Promise.resolve(),
    readPosted: () => Promise.resolve({ ok: true, record: null }),
    postedElsewhere: () => Promise.resolve({}),
    writePosted: () => Promise.resolve(true),
  };
}

function memoryRelocations(
  initial: Record<string, string> = {},
): RepoRelocations & { entries: Map<string, string> } {
  const entries = new Map(Object.entries(initial));
  return {
    entries,
    get: (authored) => entries.get(authored) ?? null,
    locals: () => [...entries.values()],
    remember: (authored, local) => {
      entries.set(authored, local);
    },
    forget: (authored) => {
      entries.delete(authored);
    },
  };
}

function depsFor(store: SessionStore, overrides: Partial<ReviewOpenDeps> = {}): ReviewOpenDeps {
  return {
    runner,
    store,
    progress: emptyProgress(),
    relocations: memoryRelocations(),
    worktreesDir: join(root, "worktrees"),
    recentReads: createRecentReads(),
    ...overrides,
  };
}

function open(path: string, repoPath: string | null = null): ReviewOpenRequest {
  return { path, repo: repoPath };
}

function writeReview(name: string, text: string): string {
  const sealed = sealedFiles(filesOfArtifact(ReviewArtifact.parse(JSON.parse(text))));
  const zipped = sealed.ok ? zipReview(sealed.files, "a.reviewer") : null;
  if (zipped === null || !zipped.ok) {
    throw new Error("the fixture did not zip");
  }
  const path = join(root, name);
  writeFileSync(path, zipped.bytes);
  reviewFiles.push(path);
  return path;
}

function pickNext(directory: string | null): void {
  vi.mocked(dialog.showOpenDialog).mockResolvedValueOnce(
    directory === null
      ? { canceled: true, filePaths: [] }
      : { canceled: false, filePaths: [directory] },
  );
}

describe("openReviewFromPath", () => {
  it("creates a session and answers opened with its id for a valid path", async () => {
    const { store, createFromReview } = spyStore();
    const path = writeReview("x.reviewer.zip", artifactFor(repo));

    const response = await openReviewFromPath(depsFor(store), open(path));

    expect(response).toEqual({
      ok: true,
      value: { kind: "opened", sessionId: CREATED_ID, created: true },
    });
    expect(createFromReview).toHaveBeenCalledTimes(1);
    expect(createFromReview.mock.calls[0]?.[1].reviewDiff).toEqual({ kind: "refs", base, head });
  });

  it("seats the session on the work-tree toplevel, and keeps the path the artifact named as its origin", async () => {
    const { store, createFromReview } = spyStore();
    const path = writeReview("sub.reviewer.zip", artifactFor(join(repo, "src")));

    const response = await openReviewFromPath(depsFor(store), open(path));

    expect(response).toEqual({
      ok: true,
      value: { kind: "opened", sessionId: CREATED_ID, created: true },
    });
    expect(createFromReview.mock.calls[0]?.[1].repo).toEqual({ path: repo, name: basename(repo) });
    expect(createFromReview.mock.calls[0]?.[0].repo.path).toBe(join(repo, "src"));
  });

  it("refuses an artifact naming a directory that is not a git work tree", async () => {
    const { store, createFromReview } = spyStore();
    const path = writeReview("hostile.reviewer.zip", artifactFor(secrets));

    const response = await openReviewFromPath(depsFor(store), open(path));

    expect(response).toEqual({
      ok: false,
      failure: { code: "repoUnavailable", reason: { code: "notARepo", path: secrets } },
    });
    expect(createFromReview).not.toHaveBeenCalled();
  });

  it("refuses an artifact naming a git directory, which has no work tree to read", async () => {
    const { store, createFromReview } = spyStore();
    const gitDir = join(repo, ".git");
    const path = writeReview("gitdir.reviewer.zip", artifactFor(gitDir));

    const response = await openReviewFromPath(depsFor(store), open(path));

    expect(response).toEqual({
      ok: false,
      failure: { code: "repoUnavailable", reason: { code: "notARepo", path: gitDir } },
    });
    expect(createFromReview).not.toHaveBeenCalled();
  });

  it("refuses an artifact naming a path that does not exist", async () => {
    const { store, createFromReview } = spyStore();
    const missing = join(root, "gone");
    const path = writeReview("missing.reviewer.zip", artifactFor(missing));

    const response = await openReviewFromPath(depsFor(store), open(path));

    expect(response).toEqual({
      ok: false,
      failure: { code: "repoUnavailable", reason: { code: "notARepo", path: missing } },
    });
    expect(createFromReview).not.toHaveBeenCalled();
  });

  it("refuses an artifact naming a file rather than a directory", async () => {
    const { store, createFromReview } = spyStore();
    const file = join(secrets, "id_rsa");
    const path = writeReview("file.reviewer.zip", artifactFor(file));

    const response = await openReviewFromPath(depsFor(store), open(path));

    expect(response).toEqual({
      ok: false,
      failure: { code: "repoUnavailable", reason: { code: "notARepo", path: file } },
    });
    expect(createFromReview).not.toHaveBeenCalled();
  });

  it("refuses a refs-only artifact whose head this checkout does not have, naming it", async () => {
    const { store, createFromReview } = spyStore();
    const path = writeReview("unfetched.reviewer.zip", artifactFor(repo, { head: MISSING_SHA }));

    const response = await openReviewFromPath(depsFor(store), open(path));

    expect(response).toEqual({
      ok: false,
      failure: { code: "refsUnavailable", missing: [MISSING_SHA] },
    });
    expect(createFromReview).not.toHaveBeenCalled();
  });

  it("rejects a wrong extension without importing (no session created)", async () => {
    const { store, createFromReview } = spyStore();
    const path = writeReview("x.txt", artifactFor(repo));

    const response = await openReviewFromPath(depsFor(store), open(path));

    expect(response).toEqual({ ok: false, failure: { code: "wrongExtension" } });
    expect(createFromReview).not.toHaveBeenCalled();
  });
});

describe("a review that carries its own diff", () => {
  it("opens off its patch alone when the repo it names is not on this machine", async () => {
    const { store, createFromReview } = spyStore();
    const path = writeReview("frozen.reviewer.zip", artifactFor(BOX_REPO, { patch }));

    const response = await openReviewFromPath(depsFor(store), open(path));

    expect(response).toEqual({
      ok: true,
      value: { kind: "opened", sessionId: CREATED_ID, created: true },
    });
    const opened = createFromReview.mock.calls[0]?.[1];
    expect(opened?.reviewDiff).toEqual({ kind: "frozenPatch", patch });
    expect(opened?.repo.path).toBe(BOX_REPO);
  });

  it("goes live beside a checkout whose refs reproduce the patch it carries", async () => {
    const { store, createFromReview } = spyStore();
    const path = writeReview("pulled.reviewer.zip", artifactFor(repo, { patch }));

    await openReviewFromPath(depsFor(store), open(path));

    const opened = createFromReview.mock.calls[0]?.[1];
    expect(opened?.reviewDiff).toEqual({ kind: "refs", base, head });
    expect(opened?.repo.path).toBe(repo);
  });

  it("opens frozen, not failed, when this checkout lacks its head", async () => {
    const { store, createFromReview } = spyStore();
    const path = writeReview(
      "behind.reviewer.zip",
      artifactFor(repo, { patch, head: MISSING_SHA }),
    );

    const response = await openReviewFromPath(depsFor(store), open(path));

    expect(response.ok).toBe(true);
    const opened = createFromReview.mock.calls[0]?.[1];
    expect(opened?.reviewDiff).toEqual({ kind: "frozenPatch", patch });
    expect(opened?.repo.path).toBe(repo);
  });

  it("stays frozen when its refs resolve but spell a different diff than its patch", async () => {
    const { store, createFromReview } = spyStore();
    const path = writeReview("worktree.reviewer.zip", artifactFor(repo, { patch, base: head }));

    await openReviewFromPath(depsFor(store), open(path));

    expect(createFromReview.mock.calls[0]?.[1].reviewDiff).toEqual({ kind: "frozenPatch", patch });
  });
});

describe("a review written in a Review Pull Request… worktree", () => {
  const WORKTREE_PR = { host: "github.com", owner: "acme", repo: "widget", number: 12 } as const;
  const NAMED_PR = { host: "github.com", owner: "acme", repo: "widget", number: 99 } as const;
  let worktrees: string;
  let linked: string;
  let checkout: string;

  beforeAll(() => {
    worktrees = join(root, "pr-worktrees");
    checkout = join(worktrees, "acme", "widget-12");
    mkdirSync(join(worktrees, "acme"), { recursive: true });
    git(root, "clone", "-q", repo, checkout);
    linked = join(root, "pr-worktrees-link");
    symlinkSync(worktrees, linked);
  });

  async function originOf(artifact: string, worktreesDir: string): Promise<unknown> {
    const { store, createFromReview } = spyStore();
    const path = writeReview("pr.reviewer.zip", artifact);
    await openReviewFromPath(depsFor(store, { worktreesDir }), open(path));
    return createFromReview.mock.results[0]?.value.reviewOrigin.pr;
  }

  it("knows the worktree's pull request when the artifact names none", async () => {
    expect(await originOf(artifactFor(checkout), worktrees)).toEqual(WORKTREE_PR);
  });

  it("matches through a worktrees directory reached by a symlink", async () => {
    expect(await originOf(artifactFor(checkout), linked)).toEqual(WORKTREE_PR);
  });

  it("keeps the pull request the artifact names over the worktree's", async () => {
    expect(await originOf(artifactFor(checkout, { pr: NAMED_PR }), worktrees)).toEqual(NAMED_PR);
  });

  it("infers nothing for a checkout outside the worktrees directory, or with no directory yet", async () => {
    expect(await originOf(artifactFor(repo), worktrees)).toBeNull();
    expect(await originOf(artifactFor(checkout), join(root, "never-made"))).toBeNull();
  });
});

describe("relocating a review's repository", () => {
  it("reads an artifact against the checkout `rvw open --repo` handed over, and remembers it", async () => {
    const { store } = spyStore();
    const relocations = memoryRelocations();
    const path = writeReview("box.reviewer.zip", artifactFor(BOX_REPO));

    const session = (
      await importReviewSessionFromArg(
        depsFor(store, { relocations }),
        open(path, join(repo, "src")),
      )
    )?.opened;

    expect(session?.reviewDiff).toEqual({ kind: "refs", base, head });
    expect(session?.source.repo.path).toBe(repo);
    expect(relocations.entries.get(BOX_REPO)).toBe(repo);
  });

  it("opens live from a remembered checkout with nothing handed over", async () => {
    const { store, createFromReview } = spyStore();
    const relocations = memoryRelocations({ [BOX_REPO]: repo });
    const path = writeReview("again.reviewer.zip", artifactFor(BOX_REPO, { patch }));

    await openReviewFromPath(depsFor(store, { relocations }), open(path));

    const opened = createFromReview.mock.calls[0]?.[1];
    expect(opened?.reviewDiff).toEqual({ kind: "refs", base, head });
    expect(opened?.repo.path).toBe(repo);
  });

  it("forgets a remembered checkout that is no longer a repository", async () => {
    const { store, createFromReview } = spyStore();
    const relocations = memoryRelocations({ [BOX_REPO]: secrets });
    const path = writeReview("stale.reviewer.zip", artifactFor(BOX_REPO, { patch }));

    await openReviewFromPath(depsFor(store, { relocations }), open(path));

    expect(createFromReview.mock.calls[0]?.[1].reviewDiff).toEqual({ kind: "frozenPatch", patch });
    expect(relocations.entries.has(BOX_REPO)).toBe(false);
  });

  it("keeps a remembered checkout that only lacks the commits so far", async () => {
    const { store } = spyStore();
    const relocations = memoryRelocations({ [BOX_REPO]: repo });
    const path = writeReview(
      "unfetched.reviewer.zip",
      artifactFor(BOX_REPO, { patch, head: MISSING_SHA }),
    );

    await openReviewFromPath(depsFor(store, { relocations }), open(path));

    expect(relocations.entries.get(BOX_REPO)).toBe(repo);
  });

  it("does not remember a handed-over path that did not make the review live", async () => {
    const { store } = spyStore();
    const relocations = memoryRelocations();
    const path = writeReview("wrong.reviewer.zip", artifactFor(BOX_REPO, { patch }));

    const session = (
      await importReviewSessionFromArg(depsFor(store, { relocations }), open(path, stranger))
    )?.opened;

    expect(session?.reviewDiff).toEqual({ kind: "frozenPatch", patch });
    expect(relocations.entries.size).toBe(0);
  });

  it("re-seats a review already open when `rvw open --repo` names its checkout", async () => {
    const { store, createFromReview, update } = spyStore();
    const deps = depsFor(store);
    const path = writeReview("reopen.reviewer.zip", artifactFor(BOX_REPO, { patch }));
    await openReviewFromPath(deps, open(path));

    const session = (await importReviewSessionFromArg(deps, open(path, repo)))?.opened;

    expect(createFromReview).toHaveBeenCalledTimes(1);
    expect(session?.id).toBe(CREATED_ID);
    expect(session?.reviewDiff).toEqual({ kind: "refs", base, head });
    expect(update).toHaveBeenCalledWith(session);
  });
});

describe("locateReviewRepo", () => {
  async function openFrozen(
    name: string,
    extra: Record<string, unknown> = {},
  ): Promise<{
    deps: ReviewOpenDeps;
    store: SessionStore;
    relocations: RepoRelocations & { entries: Map<string, string> };
  }> {
    const { store } = spyStore();
    const relocations = memoryRelocations();
    const deps = depsFor(store, { relocations });
    const path = writeReview(name, artifactFor(BOX_REPO, { patch, ...extra }));
    await openReviewFromPath(deps, open(path));
    return { deps, store, relocations };
  }

  function stored(store: SessionStore): Session | undefined {
    return store.list().sessions.find((session) => session.id === CREATED_ID);
  }

  it("re-seats an open frozen review on the picked checkout, and remembers it", async () => {
    const { deps, store, relocations } = await openFrozen("locate.reviewer.zip");
    pickNext(repo);

    const response = await locateReviewRepo(deps, { kind: "session", sessionId: CREATED_ID });

    expect(response).toEqual({
      ok: true,
      value: { kind: "opened", sessionId: CREATED_ID, created: false },
    });
    expect(stored(store)?.reviewDiff).toEqual({ kind: "refs", base, head });
    expect(stored(store)?.source.repo.path).toBe(repo);
    expect(relocations.entries.get(BOX_REPO)).toBe(repo);
  });

  it("reports a picked directory that is not a repository, and the review stays frozen", async () => {
    const { deps, store, relocations } = await openFrozen("not-a-repo.reviewer.zip");
    pickNext(secrets);

    const response = await locateReviewRepo(deps, { kind: "session", sessionId: CREATED_ID });

    expect(response).toEqual({
      ok: false,
      failure: { code: "repoUnavailable", reason: { code: "notARepo", path: secrets } },
    });
    expect(stored(store)?.reviewDiff).toEqual({ kind: "frozenPatch", patch });
    expect(relocations.entries.size).toBe(0);
  });

  it("reports a repository that does not have the review's commits", async () => {
    const { deps, store } = await openFrozen("stranger.reviewer.zip");
    pickNext(stranger);

    const response = await locateReviewRepo(deps, { kind: "session", sessionId: CREATED_ID });

    expect(response).toEqual({
      ok: false,
      failure: { code: "refsUnavailable", missing: [base, head] },
    });
    expect(stored(store)?.reviewDiff?.kind).toBe("frozenPatch");
  });

  it("reports a checkout whose refs spell a different diff than the review carries", async () => {
    const { deps, store } = await openFrozen("moved.reviewer.zip", { base: head });
    pickNext(repo);

    const response = await locateReviewRepo(deps, { kind: "session", sessionId: CREATED_ID });

    expect(response).toEqual({ ok: false, failure: { code: "patchMismatch" } });
    expect(stored(store)?.reviewDiff?.kind).toBe("frozenPatch");
  });

  it("changes nothing on a dismissed picker, or for a review that is not open", async () => {
    const { deps, store } = await openFrozen("dismissed.reviewer.zip");
    pickNext(null);

    expect(await locateReviewRepo(deps, { kind: "session", sessionId: CREATED_ID })).toEqual({
      ok: true,
      value: { kind: "canceled" },
    });
    expect(stored(store)?.reviewDiff?.kind).toBe("frozenPatch");
    expect(await locateReviewRepo(deps, { kind: "session", sessionId: OPEN_ID })).toEqual({
      ok: true,
      value: { kind: "canceled" },
    });
    expect(dialog.showOpenDialog).toHaveBeenCalledTimes(1);
  });

  it("opens an artifact that could not open, against the picked checkout", async () => {
    const { store, createFromReview } = spyStore();
    const deps = depsFor(store);
    const path = writeReview("refs-only.reviewer.zip", artifactFor(BOX_REPO));
    expect((await openReviewFromPath(deps, open(path))).ok).toBe(false);
    pickNext(repo);

    const response = await locateReviewRepo(deps, { kind: "artifact", path });

    expect(response).toEqual({
      ok: true,
      value: { kind: "opened", sessionId: CREATED_ID, created: true },
    });
    expect(createFromReview.mock.calls[0]?.[1].reviewDiff).toEqual({ kind: "refs", base, head });
  });
});

describe("one tab per artifact", () => {
  function openOn(path: string): Session {
    return {
      id: OPEN_ID,
      source: { kind: "local", repo: { path: repo, name: basename(repo) } },
      base: null,
      head: null,
      commitSelection: null,
      selectedFilePath: null,
      scrollTop: 0,
      comments: [],
      layers: [],
      overview: null,
      reviewDiff: null,
      reviewSubrange: null,
      reviewOrigin: null,
      reviewPath: path,
      ...NO_PROGRESS,
    };
  }

  it("answers with the open session, and creates nothing, for a review already open", async () => {
    const path = writeReview("dupe.reviewer.zip", artifactFor(repo));
    const { store, createFromReview } = spyStore([openOn(path)]);

    const response = await openReviewFromPath(depsFor(store), open(path));

    expect(response).toEqual({
      ok: true,
      value: { kind: "opened", sessionId: OPEN_ID, created: false },
    });
    expect(createFromReview).not.toHaveBeenCalled();
  });

  it("matches through a symlink, so a link and its target are one tab", async () => {
    const path = writeReview("real.reviewer.zip", artifactFor(repo));
    const link = join(root, "link.reviewer.zip");
    symlinkSync(path, link);
    reviewFiles.push(link);
    const { store, createFromReview } = spyStore([openOn(realpathSync(path))]);

    const response = await openReviewFromPath(depsFor(store), open(link));

    expect(response).toEqual({
      ok: true,
      value: { kind: "opened", sessionId: OPEN_ID, created: false },
    });
    expect(createFromReview).not.toHaveBeenCalled();
  });

  it("still refuses a path that is not a review, rather than deduping it", async () => {
    const path = writeReview("x.txt", artifactFor(repo));
    const { store } = spyStore([openOn(path)]);

    const response = await openReviewFromPath(depsFor(store), open(path));

    expect(response).toEqual({ ok: false, failure: { code: "wrongExtension" } });
  });

  it("seeds a newly opened review with the progress already recorded against it", async () => {
    const path = writeReview("resume.reviewer.zip", artifactFor(repo));
    const { store, createFromReview } = spyStore();
    const recorded = {
      readFiles: { "src/a.ts": "modified::aaa..bbb" },
      collapsedFiles: ["src/a.ts"],
      foldsSeeded: true,
      readTotal: 5,
      resolvedComments: {},
    };
    const progress: ProgressStore = { ...emptyProgress(), read: () => Promise.resolve(recorded) };

    await openReviewFromPath(depsFor(store, { progress }), open(path));

    expect(createFromReview).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ path: realpathSync(path), progress: recorded }),
      "front",
    );
  });
});

describe("importReviewSessionFromArg", () => {
  it("returns the created session for a valid launch arg", async () => {
    const { store, createFromReview } = spyStore();
    const path = writeReview("x.reviewer.zip", artifactFor(repo));

    const session = (await importReviewSessionFromArg(depsFor(store), open(path)))?.opened;

    expect(session?.id).toBe(CREATED_ID);
    expect(createFromReview).toHaveBeenCalledTimes(1);
  });

  it("opens emit's pull request review behind the reader's tab; a branch's, or a plain open, in front", async () => {
    const { store, createFromReview } = spyStore();
    const pr = { host: "github.com", owner: "acme", repo: "widget", number: 7 };
    const ofPr = writeReview("pr.reviewer.zip", artifactFor(repo, { pr }));
    const ofPrOpened = writeReview("pr-opened.reviewer.zip", artifactFor(repo, { pr }));
    const ofBranch = writeReview("branch.reviewer.zip", artifactFor(repo));
    const emitted = (path: string) => ({ ...open(path), behind: true });

    expect((await importReviewSessionFromArg(depsFor(store), emitted(ofPr)))?.behind).toBe(true);
    expect(createFromReview.mock.calls[0]?.[2]).toBe("background");
    expect((await importReviewSessionFromArg(depsFor(store), emitted(ofBranch)))?.behind).toBe(
      false,
    );
    expect(createFromReview.mock.calls[1]?.[2]).toBe("front");
    expect((await importReviewSessionFromArg(depsFor(store), open(ofPrOpened)))?.behind).toBe(
      false,
    );
    expect(createFromReview.mock.calls[2]?.[2]).toBe("front");
  });

  it("returns null (no session, logged) for a bad launch arg", async () => {
    const { store, createFromReview } = spyStore();
    const path = writeReview("x.txt", artifactFor(repo));
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const arrival = await importReviewSessionFromArg(depsFor(store), open(path));

    expect(arrival).toBeNull();
    expect(createFromReview).not.toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  it("returns null for a launch arg whose artifact names a non-repo", async () => {
    const { store, createFromReview } = spyStore();
    const path = writeReview("hostile.reviewer.zip", artifactFor(secrets));
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const arrival = await importReviewSessionFromArg(depsFor(store), open(path));

    expect(arrival).toBeNull();
    expect(createFromReview).not.toHaveBeenCalled();
    errorSpy.mockRestore();
  });
});

describe("repinReviewSessions", () => {
  let storeDirs: string[] = [];

  afterEach(() => {
    for (const dir of storeDirs) {
      rmSync(dir, { recursive: true, force: true });
    }
    storeDirs = [];
  });

  function realStore(): SessionStore {
    const dir = mkdtempSync(join(tmpdir(), "reviewer-repin-"));
    storeDirs.push(dir);
    return createSessionStore({ directory: dir, writeDebounceMs: 0 });
  }

  function reviewOf(repoPath: string, extra: Partial<ImportedReview> = {}): ImportedReview {
    return {
      repo: { path: repoPath, name: basename(repoPath) },
      base,
      head,
      patch,
      reviewedHead: null,
      pr: null,
      overview: null,
      comments: [],
      layers: [],
      ...extra,
    };
  }

  it("thaws a review opened frozen once its repo and refs are on this machine", async () => {
    const store = realStore();
    const created = store.createFromReview(reviewOf(repo), {
      path: "/reviews/thaw.reviewer.zip",
      progress: NO_PROGRESS,
      repo: { path: repo, name: basename(repo) },
      reviewDiff: { kind: "frozenPatch", patch },
      worktreePullRequest: null,
    });

    await repinReviewSessions({ runner, store, relocations: memoryRelocations() });

    const [session] = store.list().sessions;
    expect(session?.id).toBe(created.id);
    expect(session?.reviewDiff).toEqual({ kind: "refs", base, head });
  });

  it("thaws through a remembered relocation when the authored path is not here", async () => {
    const store = realStore();
    store.createFromReview(reviewOf(BOX_REPO), {
      path: "/reviews/box.reviewer.zip",
      progress: NO_PROGRESS,
      repo: { path: BOX_REPO, name: "app" },
      reviewDiff: { kind: "frozenPatch", patch },
      worktreePullRequest: null,
    });

    await repinReviewSessions({
      runner,
      store,
      relocations: memoryRelocations({ [BOX_REPO]: repo }),
    });

    const [session] = store.list().sessions;
    expect(session?.reviewDiff).toEqual({ kind: "refs", base, head });
    expect(session?.source.repo.path).toBe(repo);
    expect(session?.reviewOrigin?.repo.path).toBe(BOX_REPO);
  });

  it("freezes a live review whose head is gone, dropping a subrange it can no longer narrow", async () => {
    const store = realStore();
    const created = store.createFromReview(reviewOf(repo, { head: MISSING_SHA }), {
      path: "/reviews/gone.reviewer.zip",
      progress: NO_PROGRESS,
      repo: { path: repo, name: basename(repo) },
      reviewDiff: { kind: "refs", base, head: MISSING_SHA },
      worktreePullRequest: null,
    });
    store.update({
      ...created,
      reviewSubrange: { kind: "commitRange", first: base, last: base },
    });

    await repinReviewSessions({ runner, store, relocations: memoryRelocations() });

    const [session] = store.list().sessions;
    expect(session?.reviewDiff).toEqual({ kind: "frozenPatch", patch });
    expect(session?.reviewSubrange).toBeNull();
  });

  it("leaves a refs-only review alone, even with its repo gone", async () => {
    const store = realStore();
    const created = store.createFromReview(reviewOf(BOX_REPO, { patch: null }), {
      path: "/reviews/refs.reviewer.zip",
      progress: NO_PROGRESS,
      repo: { path: BOX_REPO, name: "app" },
      reviewDiff: { kind: "refs", base, head },
      worktreePullRequest: null,
    });

    await repinReviewSessions({ runner, store, relocations: memoryRelocations() });

    expect(store.list().sessions).toEqual([created]);
  });
});
