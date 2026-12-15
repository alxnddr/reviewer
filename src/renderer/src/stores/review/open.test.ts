import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import type { Session } from "../../../../shared/session";
import {
  importArtifact,
  reviewOriginFor,
  ReviewArtifact,
  type ImportedReview,
  type ReviewOrigin,
  type ReviewStamp,
} from "../../../../shared/review";
import { NO_DISCARDS } from "../../../../shared/comment-discard";
import {
  buildDiffItems,
  type CommentSlot,
  type DiffItemsInput,
} from "../../../../shared/diff/comment-annotations";
import { MULTI_STATUS_PATCH } from "../../../../shared/diff/fixtures";
import { parsePatch } from "../../../../shared/diff/patch";
import { resolveLayerScroll, stepLayer } from "../../../../shared/layers";
import {
  BRANCH_LIST,
  DIRTY_ENTRIES,
  makeBridge,
  stubBridge,
  SESSION_ID,
  SHA_A,
  SHA_B,
} from "../__fixtures__/bridge";
import {
  ID_A,
  ID_B,
  store,
  active,
  slice,
  openFixtureRepo,
  storedSession,
  hydrateWith,
  freshStorePerTest,
} from "../__fixtures__/review-store";

freshStorePerTest();

const PLAIN: Omit<DiffItemsInput, "files" | "comments" | "frozen"> = {
  ui: { editing: null, draft: null },
  diffStyle: "unified",
  collapsedPaths: new Set(),
  discards: NO_DISCARDS,
  movedBlocks: [],
};

describe("useReviewStore.openRepository", () => {
  it("loads log and branches, brushes the newest entry, and renders its diff", async () => {
    const bridge = makeBridge({});
    await openFixtureRepo(bridge);

    const state = active();
    expect(state.repo).toEqual({ path: "/repo", name: "repo" });
    expect(state.log).toEqual({ phase: "loaded", entries: DIRTY_ENTRIES });
    expect(state.branches).toEqual({ phase: "loaded", list: BRANCH_LIST });
    expect(state.brush).toEqual({ anchor: 0, focus: 0 });
    expect(state.selection).toEqual({ kind: "uncommitted" });
    expect(state.diff.phase).toBe("loaded");
    if (state.diff.phase === "loaded") {
      expect(state.diff.files.map((file) => file.path)).toEqual(
        parsePatch(MULTI_STATUS_PATCH, "test").map((file) => file.path),
      );
    }
    expect(state.selectedFilePath).toBe("added.txt");
    expect(bridge.getDiff).toHaveBeenCalledWith({
      repoPath: "/repo",
      selection: { kind: "uncommitted" },
    });
  });

  it("creates the session in main and activates it", async () => {
    const bridge = makeBridge({});
    await openFixtureRepo(bridge);

    expect(bridge.createSession).toHaveBeenCalledWith({
      source: { kind: "local", repo: { path: "/repo", name: "repo" } },
    });
    expect(store.getState().activeSessionId).toBe(SESSION_ID);
  });

  it("opens on the checked-out branch's own history, with no comparison asked for", async () => {
    await openFixtureRepo(makeBridge({}));

    expect(active().base).toBeNull();
    expect(active().head).toBe("feature/x");
  });

  it("stays session-less when the dialog is canceled", async () => {
    await openFixtureRepo(
      makeBridge({
        openRepo: vi.fn().mockResolvedValue({ ok: true, value: { kind: "canceled" } }),
      }),
    );

    expect(store.getState().sessions).toEqual({});
    expect(store.getState().activeSessionId).toBeNull();
  });

  it("surfaces a failed log as a typed failure in the diff pane, never a crash", async () => {
    await openFixtureRepo(
      makeBridge({
        getCommitLog: vi
          .fn()
          .mockResolvedValue({ ok: false, failure: { code: "notARepo", path: "/repo" } }),
      }),
    );

    const state = active();
    expect(state.log).toEqual({ phase: "failed", failure: { code: "notARepo", path: "/repo" } });
    expect(state.diff).toEqual({
      phase: "failed",
      failure: { code: "notARepo", path: "/repo" },
    });
  });

  it("keeps commits mode working when only the branch listing fails", async () => {
    const bridge = makeBridge({
      listBranches: vi.fn().mockResolvedValue({ ok: false, failure: { code: "timeout" } }),
    });
    await openFixtureRepo(bridge);

    const state = active();
    expect(state.branches).toEqual({ phase: "failed", failure: { code: "timeout" } });
    expect(state.diff.phase).toBe("loaded");
  });

  it("shows empty, not a selection, for a repo with no commits and a clean tree", async () => {
    await openFixtureRepo(
      makeBridge({
        getCommitLog: vi.fn().mockResolvedValue({ ok: true, value: { entries: [] } }),
      }),
    );

    const state = active();
    expect(state.brush).toBeNull();
    expect(state.selection).toBeNull();
    expect(state.diff.phase).toBe("empty");
  });

  it("reports a failed open on the empty state when no session exists", async () => {
    await openFixtureRepo(
      makeBridge({
        openRepo: vi.fn().mockResolvedValue({ ok: false, failure: { code: "gitMissing" } }),
      }),
    );

    expect(store.getState().sessions).toEqual({});
    expect(store.getState().openFailure).toEqual({ code: "gitMissing" });
  });

  it("a failed open with a session active stays app-level and leaves the slice untouched", async () => {
    const bridge = makeBridge({});
    await openFixtureRepo(bridge);
    const before = active();

    vi.mocked(bridge.openRepo).mockResolvedValue({
      ok: false,
      failure: { code: "notARepo", path: "/picked" },
    });
    await store.getState().openRepository();

    expect(store.getState().openFailure).toEqual({ code: "notARepo", path: "/picked" });
    expect(active()).toBe(before);
  });

  it("does nothing without the bridge (browser gate run)", async () => {
    vi.stubGlobal("window", {});

    await store.getState().openRepository();

    expect(store.getState().sessions).toEqual({});
  });

  it("a canceled second open does not strand the first open's in-flight fetches", async () => {
    let resolveLog: (value: unknown) => void = () => {};
    const bridge = makeBridge({
      getCommitLog: vi.fn().mockReturnValue(
        new Promise((resolve) => {
          resolveLog = resolve;
        }),
      ),
    });
    vi.stubGlobal("window", { reviewer: bridge });
    const first = store.getState().openRepository();

    vi.mocked(bridge.openRepo).mockResolvedValue({ ok: true, value: { kind: "canceled" } });
    await store.getState().openRepository();

    resolveLog({ ok: true, value: { entries: DIRTY_ENTRIES } });
    await first;

    expect(active().diff.phase).toBe("loaded");
  });
});

describe("useReviewStore review-open flows", () => {
  it("opens a dropped review: re-lists main's session, activates it, and clears any failure", async () => {
    const bridge = makeBridge({
      openReviewByPath: vi.fn().mockResolvedValue({
        ok: true,
        value: { kind: "opened", sessionId: ID_A },
      }),
      listSessions: vi.fn().mockResolvedValue({
        sessions: [storedSession(ID_A, "/repo-a")],
        activeSessionId: ID_A,
      }),
    });
    store.setState({ reviewOpenFailure: { code: "unreadable" } });
    vi.stubGlobal("window", { reviewer: bridge });

    await store.getState().openReviewByPath("/abs/x.reviewer.json");

    expect(bridge.openReviewByPath).toHaveBeenCalledWith({ path: "/abs/x.reviewer.json" });
    expect(store.getState().activeSessionId).toBe(ID_A);
    expect(slice(ID_A).repo).toEqual({ path: "/repo-a", name: "repo-a" });
    expect(slice(ID_A).log?.phase).toBe("loaded");
    expect(store.getState().reviewOpenFailure).toBeNull();
  });

  it("surfaces a typed failure and creates no session when the open fails", async () => {
    const bridge = stubBridge({
      openReview: vi.fn().mockResolvedValue({
        ok: false,
        failure: { code: "invalidContent", reason: "repo — Repo path must be absolute" },
      }),
    });

    await store.getState().openReview();

    expect(store.getState().reviewOpenFailure).toEqual({
      code: "invalidContent",
      reason: "repo — Repo path must be absolute",
    });
    expect(store.getState().sessions).toEqual({});
    expect(bridge.listSessions).not.toHaveBeenCalled();
  });

  it("leaves state untouched on a dialog cancel", async () => {
    const bridge = stubBridge({
      openReview: vi.fn().mockResolvedValue({ ok: true, value: { kind: "canceled" } }),
    });

    await store.getState().openReview();

    expect(store.getState().sessions).toEqual({});
    expect(store.getState().reviewOpenFailure).toBeNull();
    expect(bridge.listSessions).not.toHaveBeenCalled();
  });

  it("a dropped File with no disk path yields a typed failure and never invokes with an empty path", async () => {
    const bridge = stubBridge({ getPathForFile: vi.fn().mockReturnValue(null) });

    await store.getState().openDroppedFile(new File(["{}"], "x.reviewer.json"));

    expect(store.getState().reviewOpenFailure).toEqual({ code: "unreadable" });
    expect(bridge.openReviewByPath).not.toHaveBeenCalled();
  });

  it("a dropped File with a disk path opens that path", async () => {
    const bridge = stubBridge({
      getPathForFile: vi.fn().mockReturnValue("/abs/x.reviewer.json"),
      openReviewByPath: vi.fn().mockResolvedValue({ ok: true, value: { kind: "canceled" } }),
    });

    await store.getState().openDroppedFile(new File(["{}"], "x.reviewer.json"));

    expect(bridge.getPathForFile).toHaveBeenCalledTimes(1);
    expect(bridge.openReviewByPath).toHaveBeenCalledWith({ path: "/abs/x.reviewer.json" });
  });

  it("syncSessions adds a pushed session and adopts main's active without re-deriving the live one", async () => {
    const bridge = makeBridge({});
    await hydrateWith(bridge, {
      sessions: [storedSession(ID_A, "/repo-a")],
      activeSessionId: ID_A,
    });
    const derivedA = slice(ID_A);
    expect(derivedA.needsDerive).toBe(false);

    vi.mocked(bridge.listSessions).mockResolvedValue({
      sessions: [storedSession(ID_A, "/repo-a"), storedSession(ID_B, "/repo-b")],
      activeSessionId: ID_B,
    });
    await store.getState().syncSessions();

    expect(slice(ID_A)).toBe(derivedA);
    expect(store.getState().activeSessionId).toBe(ID_B);
    expect(slice(ID_B).needsDerive).toBe(false);
    expect(slice(ID_B).log?.phase).toBe("loaded");
  });
});

describe("locating a review's repository", () => {
  const ORIGIN: ReviewOrigin = {
    repo: { path: "/home/box/app", name: "app" },
    base: SHA_A,
    head: SHA_B,
    patch: MULTI_STATUS_PATCH,
    reviewedHead: null,
    pr: null,
  };

  function frozenSession(): Session {
    return storedSession(ID_A, "/home/box/app", {
      reviewDiff: { kind: "frozenPatch", patch: MULTI_STATUS_PATCH },
      reviewOrigin: ORIGIN,
      reviewPath: "/reviews/box.reviewer.json",
    });
  }

  function liveSession(): Session {
    return storedSession(ID_A, "/work/app", {
      reviewDiff: { kind: "refs", base: SHA_A, head: SHA_B },
      reviewOrigin: ORIGIN,
      reviewPath: "/reviews/box.reviewer.json",
    });
  }

  it("rebuilds a slice main re-seated, keeping what the reader had done in it", async () => {
    const bridge = makeBridge({});
    await hydrateWith(bridge, { sessions: [frozenSession()], activeSessionId: ID_A });
    store.setState({
      sessions: {
        ...store.getState().sessions,
        [ID_A]: { ...slice(ID_A), readFiles: new Map([["src/a.ts", "modified::a..b"]]) },
      },
    });
    vi.mocked(bridge.listSessions).mockResolvedValue({
      sessions: [liveSession()],
      activeSessionId: ID_A,
    });

    await store.getState().syncSessions();

    expect(slice(ID_A).reviewDiff).toEqual({ kind: "refs", base: SHA_A, head: SHA_B });
    expect(slice(ID_A).repo.path).toBe("/work/app");
    expect(slice(ID_A).readFiles.get("src/a.ts")).toBe("modified::a..b");
    expect(slice(ID_A).log?.phase).toBe("loaded");
  });

  it("sends the session's pending write-back before asking main to re-seat it", async () => {
    const bridge = makeBridge({
      locateReviewRepo: vi.fn().mockResolvedValue({
        ok: true,
        value: { kind: "opened", sessionId: ID_A, created: false },
      }),
    });
    await hydrateWith(bridge, { sessions: [frozenSession()], activeSessionId: ID_A });
    store.getState().scheduleSessionWriteBack(ID_A);
    vi.mocked(bridge.listSessions).mockResolvedValue({
      sessions: [liveSession()],
      activeSessionId: ID_A,
    });

    await store.getState().locateReviewRepository({ kind: "session", sessionId: ID_A });

    const update = vi.mocked(bridge.updateSession).mock.invocationCallOrder[0] ?? Infinity;
    const locate = vi.mocked(bridge.locateReviewRepo).mock.invocationCallOrder[0] ?? -Infinity;
    expect(update).toBeLessThan(locate);
    expect(slice(ID_A).reviewDiff?.kind).toBe("refs");
  });

  it("lands a failed locate on the banner, remembering which session to retry", async () => {
    const failure = { code: "refsUnavailable", missing: [SHA_B] } as const;
    const bridge = makeBridge({
      locateReviewRepo: vi.fn().mockResolvedValue({ ok: false, failure }),
    });
    await hydrateWith(bridge, { sessions: [frozenSession()], activeSessionId: ID_A });

    await store.getState().locateReviewRepository({ kind: "session", sessionId: ID_A });

    expect(store.getState().reviewOpenFailure).toEqual(failure);
    expect(store.getState().reviewOpenLocate).toEqual({ kind: "session", sessionId: ID_A });
    expect(slice(ID_A).reviewDiff?.kind).toBe("frozenPatch");
  });

  it("offers a drop that failed on its repository a locate, and a malformed one none", async () => {
    const openReviewByPath = vi.fn().mockResolvedValue({
      ok: false,
      failure: { code: "repoUnavailable", reason: { code: "notARepo", path: "/home/box/app" } },
    });
    vi.stubGlobal("window", { reviewer: makeBridge({ openReviewByPath }) });

    await store.getState().openReviewByPath("/abs/x.reviewer.json");
    expect(store.getState().reviewOpenLocate).toEqual({
      kind: "artifact",
      path: "/abs/x.reviewer.json",
    });

    openReviewByPath.mockResolvedValue({
      ok: false,
      failure: { code: "invalidContent", reason: "repo — Repo path must be absolute" },
    });
    await store.getState().openReviewByPath("/abs/x.reviewer.json");
    expect(store.getState().reviewOpenLocate).toBeNull();

    store.getState().clearReviewOpenFailure();
    expect(store.getState().reviewOpenFailure).toBeNull();
  });
});

describe("exit gate", () => {
  const EXIT_ARTIFACT = {
    repo: "/repo",
    base: "main",
    head: SHA_A,
    comments: [
      {
        file: "src/keep.ts",
        side: "additions",
        startLine: 5,
        endLine: 6,
        body: "authored: guard",
        postable: "authored: for the author",
      },
      { file: "src/gone.ts", side: "additions", startLine: 3, endLine: 3, body: "authored: gone" },
    ],
    layers: [
      {
        label: "Keep",
        summary: "keep layer",
        ranges: [{ file: "src/keep.ts", side: "additions", startLine: 5, endLine: 6 }],
      },
      {
        label: "Gone",
        summary: "gone layer",
        ranges: [{ file: "src/gone.ts", side: "additions", startLine: 3, endLine: 3 }],
      },
    ],
  };

  const FROZEN_PATCH = [
    "diff --git a/src/keep.ts b/src/keep.ts",
    "index 1111111..2222222 100644",
    "--- a/src/keep.ts",
    "+++ b/src/keep.ts",
    "@@ -1,4 +1,7 @@",
    " k1",
    " k2",
    " k3",
    " k4",
    "+k5",
    "+k6",
    "+k7",
    "diff --git a/src/gone.ts b/src/gone.ts",
    "index 3333333..4444444 100644",
    "--- a/src/gone.ts",
    "+++ b/src/gone.ts",
    "@@ -1,2 +1,3 @@",
    " g1",
    " g2",
    "+g3",
    "",
  ].join("\n");

  const DRIFTED_PATCH = [
    "diff --git a/src/keep.ts b/src/keep.ts",
    "index 1111111..2222222 100644",
    "--- a/src/keep.ts",
    "+++ b/src/keep.ts",
    "@@ -100,2 +100,3 @@",
    " k100",
    " k101",
    "+k102",
    "",
  ].join("\n");

  function realStamp(): ReviewStamp {
    return { newId: () => randomUUID() };
  }

  function openExit(): ImportedReview {
    return importArtifact(
      ReviewArtifact.parse(EXIT_ARTIFACT),
      { leftOut: null, digest: null },
      realStamp(),
    );
  }

  function commentAnnotationOn(
    items: ReturnType<typeof buildDiffItems>,
    filePath: string,
  ): { lineNumber: number; slot: CommentSlot } | null {
    const item = items.find((entry) => entry.id === filePath);
    for (const annotation of item?.annotations ?? []) {
      const slot = annotation.metadata;
      if (slot.kind === "comment") {
        return { lineNumber: annotation.lineNumber, slot };
      }
    }
    return null;
  }

  it("degrades a drifted refs review: comments header-pin, layers fail soft, none dropped", async () => {
    const review = openExit();
    const bridge = makeBridge({
      getDiff: vi.fn().mockResolvedValue({ ok: true, value: { patch: DRIFTED_PATCH } }),
    });
    await hydrateWith(bridge, {
      sessions: [
        storedSession(ID_A, "/repo", {
          comments: review.comments,
          layers: review.layers,
          reviewOrigin: reviewOriginFor(review, null),
          reviewDiff: { kind: "refs", base: "main", head: SHA_A },
        }),
      ],
      activeSessionId: ID_A,
    });
    await vi.waitFor(() => {
      expect(slice(ID_A).diff.phase).toBe("loaded");
    });

    const current = slice(ID_A);
    const files = current.diff.phase === "loaded" ? current.diff.files : [];
    const frozen = current.reviewDiff?.kind === "frozenPatch";
    expect(frozen).toBe(false);

    const items = buildDiffItems({ ...PLAIN, files, comments: current.comments, frozen });
    const keep = commentAnnotationOn(items, "src/keep.ts");
    expect(keep?.lineNumber).toBe(0);
    expect(keep?.slot).toMatchObject({ kind: "comment", outdated: true });
    expect(keep?.slot.kind === "comment" && keep.slot.comment.startLine).toBe(5);
    expect(items.some((entry) => entry.id === "src/gone.ts")).toBe(false);

    for (const layer of current.layers) {
      expect(resolveLayerScroll(layer, current.layers, files, frozen).kind).toBe("outdated");
    }
    const [first, second] = current.layers;
    expect(stepLayer(current.layers, null, 1)).toBe(first?.id);
    expect(stepLayer(current.layers, first?.id ?? null, 1)).toBe(second?.id);
  });

  it("places every anchor of the same artifact when it embeds a frozen patch, none outdated", async () => {
    const review = openExit();
    const bridge = makeBridge({});
    await hydrateWith(bridge, {
      sessions: [
        storedSession(ID_A, "/repo", {
          comments: review.comments,
          layers: review.layers,
          reviewOrigin: reviewOriginFor(review, null),
          reviewDiff: { kind: "frozenPatch", patch: FROZEN_PATCH },
        }),
      ],
      activeSessionId: ID_A,
    });
    await vi.waitFor(() => {
      expect(slice(ID_A).diff.phase).toBe("loaded");
    });

    const current = slice(ID_A);
    const files = current.diff.phase === "loaded" ? current.diff.files : [];
    const frozen = current.reviewDiff?.kind === "frozenPatch";
    expect(frozen).toBe(true);
    expect(bridge.getDiff).not.toHaveBeenCalled();

    const items = buildDiffItems({ ...PLAIN, files, comments: current.comments, frozen });
    const keep = commentAnnotationOn(items, "src/keep.ts");
    const gone = commentAnnotationOn(items, "src/gone.ts");
    expect(keep).toMatchObject({ lineNumber: 5, slot: { outdated: false } });
    expect(gone).toMatchObject({ lineNumber: 3, slot: { outdated: false } });

    for (const layer of current.layers) {
      expect(resolveLayerScroll(layer, current.layers, files, frozen).kind).toBe("placed");
    }
  });

  it("surfaces a vanished repo as a typed failure in that review's view, siblings unaffected", async () => {
    const bridge = makeBridge({
      getDiff: vi
        .fn()
        .mockImplementation(({ repoPath }: { repoPath: string }) =>
          Promise.resolve(
            repoPath === "/repo-a"
              ? { ok: false, failure: { code: "notARepo", path: repoPath } }
              : { ok: true, value: { patch: MULTI_STATUS_PATCH } },
          ),
        ),
    });
    await hydrateWith(bridge, {
      sessions: [
        storedSession(ID_A, "/repo-a", { reviewDiff: { kind: "refs", base: "main", head: SHA_A } }),
        storedSession(ID_B, "/repo-b", { reviewDiff: { kind: "refs", base: "main", head: SHA_B } }),
      ],
      activeSessionId: ID_A,
    });

    await vi.waitFor(() => {
      expect(slice(ID_A).diff).toEqual({
        phase: "failed",
        failure: { code: "notARepo", path: "/repo-a" },
      });
    });

    store.getState().activateSession(ID_B);
    await vi.waitFor(() => {
      expect(slice(ID_B).diff.phase).toBe("loaded");
    });
    expect(slice(ID_A).diff).toEqual({
      phase: "failed",
      failure: { code: "notARepo", path: "/repo-a" },
    });
  });
});
