import { describe, expect, it, vi } from "vitest";
import type { LogEntry } from "../../../../shared/git";
import { MULTI_STATUS_PATCH } from "../../../../shared/diff/fixtures";
import { parsePatch } from "../../../../shared/diff/patch";
import { figureFiles, planSlice } from "../../lib/document-figures";
import { commitEntry, DIRTY_ENTRIES, makeBridge, SHA_A, SHA_B } from "../__fixtures__/bridge";
import { WRITE_BACK_DEBOUNCE_MS, type SessionSlice } from "../review";
import {
  ID_A,
  store,
  active,
  slice,
  openFixtureRepo,
  refsReviewSession,
  frozenReviewSession,
  hydrateWith,
  freshStorePerTest,
} from "../__fixtures__/review-store";

freshStorePerTest();

describe("brush selection driving the diff", () => {
  it("extending the brush requests the commitRangeWithUncommitted span", async () => {
    const bridge = makeBridge({});
    await openFixtureRepo(bridge);

    store.getState().applyBrush({ type: "extend", index: 1 });
    await vi.waitFor(() => {
      expect(active().diff.phase).toBe("loaded");
    });

    expect(active().selection).toEqual({
      kind: "commitRangeWithUncommitted",
      first: SHA_A,
    });
    expect(bridge.getDiff).toHaveBeenLastCalledWith({
      repoPath: "/repo",
      selection: { kind: "commitRangeWithUncommitted", first: SHA_A },
    });
  });

  it("a commit-only span maps to commitRange first=oldest last=newest", async () => {
    const bridge = makeBridge({});
    await openFixtureRepo(bridge);

    store.getState().applyBrush({ type: "set", index: 1 });
    store.getState().applyBrush({ type: "extend", index: 2 });
    await vi.waitFor(() => {
      expect(active().selection).toEqual({
        kind: "commitRange",
        first: SHA_B,
        last: SHA_A,
      });
    });
  });

  it("previewBrush moves the range without loading; commitBrush loads it", async () => {
    const bridge = makeBridge({});
    await openFixtureRepo(bridge);
    const callsAfterOpen = vi.mocked(bridge.getDiff).mock.calls.length;

    store.getState().previewBrush({ type: "extend", index: 2 });
    expect(active().brush).toEqual({ anchor: 0, focus: 2 });
    expect(vi.mocked(bridge.getDiff).mock.calls.length).toBe(callsAfterOpen);

    store.getState().commitBrush();
    await vi.waitFor(() => {
      expect(vi.mocked(bridge.getDiff).mock.calls.length).toBe(callsAfterOpen + 1);
    });
  });

  it("re-selecting the already-loaded range does not refetch", async () => {
    const bridge = makeBridge({});
    await openFixtureRepo(bridge);
    const callsAfterOpen = vi.mocked(bridge.getDiff).mock.calls.length;

    store.getState().applyBrush({ type: "set", index: 0 });
    await Promise.resolve();

    expect(vi.mocked(bridge.getDiff).mock.calls.length).toBe(callsAfterOpen);
  });

  it("a keypress the brush cannot answer persists nothing", async () => {
    vi.useFakeTimers();
    const bridge = makeBridge({});
    await openFixtureRepo(bridge);
    await vi.advanceTimersByTimeAsync(WRITE_BACK_DEBOUNCE_MS);
    const writesAfterOpen = vi.mocked(bridge.updateSession).mock.calls.length;

    store.getState().applyBrush({ type: "step", direction: -1, extend: false });
    await vi.advanceTimersByTimeAsync(WRITE_BACK_DEBOUNCE_MS);

    expect(vi.mocked(bridge.updateSession).mock.calls.length).toBe(writesAfterOpen);
  });

  it("a vanished repo surfaces as a typed failure on the next selection", async () => {
    const bridge = makeBridge({});
    await openFixtureRepo(bridge);
    vi.mocked(bridge.getDiff).mockResolvedValue({
      ok: false,
      failure: { code: "notARepo", path: "/repo" },
    });

    store.getState().applyBrush({ type: "extend", index: 1 });
    await vi.waitFor(() => {
      expect(active().diff).toEqual({
        phase: "failed",
        failure: { code: "notARepo", path: "/repo" },
      });
    });
  });

  it("a deleted ref surfaces as a typed failure, never a crash", async () => {
    const bridge = makeBridge({});
    await openFixtureRepo(bridge);
    vi.mocked(bridge.getDiff).mockResolvedValue({
      ok: false,
      failure: { code: "unknownRevision" },
    });

    store.getState().applyBrush({ type: "extend", index: 2 });
    await vi.waitFor(() => {
      expect(active().diff).toEqual({
        phase: "failed",
        failure: { code: "unknownRevision" },
      });
    });
  });
});

describe("the picker's two refs", () => {
  it("walks that branch's own history — no base, so it is a history and not a comparison", async () => {
    const bridge = makeBridge({});
    await openFixtureRepo(bridge);

    store.getState().setHead("main");
    await vi.waitFor(() => {
      expect(bridge.getCommitLog).toHaveBeenLastCalledWith({
        repoPath: "/repo",
        range: { base: null, head: "main" },
      });
    });
    expect(active().head).toBe("main");
  });

  it("lands the brush on the newest commit of the branch it just listed", async () => {
    const bridge = makeBridge({
      getCommitLog: vi
        .fn()
        .mockResolvedValueOnce({ ok: true, value: { entries: DIRTY_ENTRIES } })
        .mockResolvedValue({ ok: true, value: { entries: [commitEntry("c".repeat(40))] } }),
    });
    await openFixtureRepo(bridge);

    store.getState().setHead("main");
    await vi.waitFor(() => {
      expect(active().selection).toEqual({
        kind: "commitRange",
        first: "c".repeat(40),
        last: "c".repeat(40),
      });
    });
  });

  it("applies only the newest walk when two land on the same pair of endpoints", async () => {
    const walks: ((value: unknown) => void)[] = [];
    const bridge = makeBridge({
      getCommitLog: vi
        .fn()
        .mockResolvedValueOnce({ ok: true, value: { entries: DIRTY_ENTRIES } })
        .mockImplementation(
          () =>
            new Promise((resolve) => {
              walks.push(resolve);
            }),
        ),
    });
    await openFixtureRepo(bridge);

    store.getState().setHead("main");
    store.getState().setHead("feature/x");
    store.getState().setHead("main");
    expect(walks).toHaveLength(3);

    const newest = [commitEntry("c".repeat(40))];
    walks[2]?.({ ok: true, value: { entries: newest } });
    await vi.waitFor(() => {
      expect(active().log).toEqual({ phase: "loaded", entries: newest });
    });

    walks[0]?.({ ok: true, value: { entries: [commitEntry("d".repeat(40))] } });
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
    expect(active().log).toEqual({ phase: "loaded", entries: newest });
  });

  it("persists the listed branch, so a restored session re-locates its own selection", async () => {
    vi.useFakeTimers();
    const bridge = makeBridge({});
    await openFixtureRepo(bridge);

    store.getState().setHead("main");
    await vi.waitFor(() => expect(active().head).toBe("main"));
    await vi.advanceTimersByTimeAsync(WRITE_BACK_DEBOUNCE_MS);
    expect(bridge.updateSession).toHaveBeenLastCalledWith(
      expect.objectContaining({ head: "main" }),
    );
  });

  it("is not offered to a review session, whose list is the review's own range", async () => {
    const bridge = makeBridge({});
    await openFixtureRepo(bridge);
    const id = store.getState().activeSessionId as string;
    store.setState({
      sessions: {
        ...store.getState().sessions,
        [id]: {
          ...(store.getState().sessions[id] as SessionSlice),
          reviewOrigin: {
            repo: { path: "/repo", name: "repo" },
            base: "a",
            head: "b",
            patch: null,
            reviewedHead: null,
            pr: null,
          },
        },
      },
    });

    store.getState().setHead("main");
    expect(active().head).not.toBe("main");
  });
});

describe("a comparison driving the diff", () => {
  it("setting a base asks for base...head over the branch being listed", async () => {
    const bridge = makeBridge({});
    await openFixtureRepo(bridge);

    store.getState().setBase("main");
    await vi.waitFor(() => {
      expect(active().selection).toEqual({
        kind: "branches",
        base: "main",
        head: "feature/x",
      });
    });
    expect(bridge.getDiff).toHaveBeenLastCalledWith({
      repoPath: "/repo",
      selection: { kind: "branches", base: "main", head: "feature/x" },
    });
  });

  it("swap exchanges base and head and reloads", async () => {
    const bridge = makeBridge({});
    await openFixtureRepo(bridge);
    store.getState().setBase("main");
    await vi.waitFor(() => {
      expect(active().diff.phase).toBe("loaded");
    });

    store.getState().swapBranches();
    await vi.waitFor(() => {
      expect(active().selection).toEqual({
        kind: "branches",
        base: "feature/x",
        head: "main",
      });
    });
  });

  it("an identical pair with no delta reads as empty, not an error", async () => {
    const bridge = makeBridge({});
    await openFixtureRepo(bridge);
    vi.mocked(bridge.getDiff).mockResolvedValue({ ok: true, value: { patch: "" } });

    store.getState().setBase("main");
    await vi.waitFor(() => {
      expect(active().diff.phase).toBe("empty");
    });
  });

  it("a failed branch listing costs the comparison, not the commit list", async () => {
    const bridge = makeBridge({
      listBranches: vi.fn().mockResolvedValue({ ok: false, failure: { code: "timeout" } }),
    });
    await openFixtureRepo(bridge);

    expect(active().branches).toEqual({ phase: "failed", failure: { code: "timeout" } });
    expect(active().diff.phase).toBe("loaded");
    expect(active().selection).toEqual({ kind: "uncommitted" });
  });
});

describe("review-pinned diff", () => {
  it("reproduces a refs-pinned review's authored base..head, off the branch pickers", async () => {
    const bridge = makeBridge({});
    await hydrateWith(bridge, {
      sessions: [refsReviewSession(ID_A, "/repo-a", "main", SHA_A)],
      activeSessionId: ID_A,
    });

    await vi.waitFor(() => {
      expect(slice(ID_A).diff.phase).toBe("loaded");
    });
    expect(bridge.getDiff).toHaveBeenCalledWith({
      repoPath: "/repo-a",
      selection: { kind: "reviewRefs", base: "main", head: SHA_A },
    });
    expect(slice(ID_A).selection).toEqual({ kind: "reviewRefs", base: "main", head: SHA_A });
    expect(slice(ID_A).base).toBeNull();
    expect(slice(ID_A).commitSelection).toBeNull();
    expect(slice(ID_A).reviewSubrange).toBeNull();
    expect(bridge.getCommitLog).toHaveBeenCalledWith({
      repoPath: "/repo-a",
      range: { base: "main", head: SHA_A },
    });
  });

  it("renders a frozen embedded patch directly, never round-tripping through git:diff", async () => {
    const bridge = makeBridge({});
    await hydrateWith(bridge, {
      sessions: [frozenReviewSession(ID_A, "/repo-a", MULTI_STATUS_PATCH)],
      activeSessionId: ID_A,
    });

    await vi.waitFor(() => {
      expect(slice(ID_A).diff.phase).toBe("loaded");
    });
    const expected = parsePatch(MULTI_STATUS_PATCH, "x");
    const loaded = slice(ID_A).diff;
    expect(loaded.phase === "loaded" && loaded.files.map((file) => file.path)).toEqual(
      expected.map((file) => file.path),
    );
    expect(slice(ID_A).selection).toBeNull();
    expect(slice(ID_A).reviewDiff).toEqual({ kind: "frozenPatch", patch: MULTI_STATUS_PATCH });
    expect(bridge.getDiff).not.toHaveBeenCalled();
  });

  it("cuts a document's <Diff> slice from a frozen review's own patch, with no git", async () => {
    const bridge = makeBridge({});
    await hydrateWith(bridge, {
      sessions: [frozenReviewSession(ID_A, "/nonexistent/ci/workspace", MULTI_STATUS_PATCH)],
      activeSessionId: ID_A,
    });
    await vi.waitFor(() => {
      expect(slice(ID_A).diff.phase).toBe("loaded");
    });
    const plan = planSlice(figureFiles(slice(ID_A).diff, false), "greet.ts", {
      side: "additions",
      startLine: 2,
      endLine: 3,
    });
    expect(plan.kind).toBe("drawn");
    expect(bridge.getDiff).not.toHaveBeenCalled();
    expect(bridge.getFileContents).not.toHaveBeenCalled();
  });

  it("asks git nothing at all for a frozen review — not even its log or branches", async () => {
    const bridge = makeBridge({});
    await hydrateWith(bridge, {
      sessions: [frozenReviewSession(ID_A, "/nonexistent/ci/workspace", MULTI_STATUS_PATCH)],
      activeSessionId: ID_A,
    });

    await vi.waitFor(() => {
      expect(slice(ID_A).diff.phase).toBe("loaded");
    });
    expect(bridge.getCommitLog).not.toHaveBeenCalled();
    expect(bridge.listBranches).not.toHaveBeenCalled();
    expect(bridge.getDiff).not.toHaveBeenCalled();
    expect(slice(ID_A).log).toBeNull();
    expect(slice(ID_A).branches).toBeNull();
  });

  it("still derives log and branches for a refs review, which does need its repo", async () => {
    const bridge = makeBridge({});
    await hydrateWith(bridge, {
      sessions: [refsReviewSession(ID_A, "/repo-a", "main", SHA_A)],
      activeSessionId: ID_A,
    });

    await vi.waitFor(() => {
      expect(slice(ID_A).diff.phase).toBe("loaded");
    });
    expect(bridge.getCommitLog).toHaveBeenCalledTimes(1);
    expect(bridge.listBranches).toHaveBeenCalledTimes(1);
  });

  it("lands a non-empty but unparseable frozen patch in the visible unreadable state", async () => {
    const bridge = makeBridge({});
    await hydrateWith(bridge, {
      sessions: [frozenReviewSession(ID_A, "/repo-a", "not a patch at all")],
      activeSessionId: ID_A,
    });

    await vi.waitFor(() => {
      expect(slice(ID_A).diff.phase).toBe("unreadable");
    });
    expect(bridge.getDiff).not.toHaveBeenCalled();
  });

  it("narrows to a subset of the review's commits, keeping the pin, then resets to the full review", async () => {
    const reviewEntries: LogEntry[] = [commitEntry(SHA_A), commitEntry(SHA_B)];
    const bridge = makeBridge({
      getCommitLog: vi.fn().mockResolvedValue({ ok: true, value: { entries: reviewEntries } }),
    });
    await hydrateWith(bridge, {
      sessions: [refsReviewSession(ID_A, "/repo-a", "main", SHA_A)],
      activeSessionId: ID_A,
    });
    await vi.waitFor(() => {
      expect(slice(ID_A).diff.phase).toBe("loaded");
    });
    expect(slice(ID_A).reviewSubrange).toBeNull();
    expect(slice(ID_A).brush).toEqual({ anchor: 0, focus: 1 });

    store.getState().applyBrush({ type: "set", index: 0 });
    await vi.waitFor(() => {
      expect(slice(ID_A).selection).toEqual({ kind: "commitRange", first: SHA_A, last: SHA_A });
    });
    expect(slice(ID_A).reviewDiff).toEqual({ kind: "refs", base: "main", head: SHA_A });
    expect(slice(ID_A).reviewSubrange).toEqual({ kind: "commitRange", first: SHA_A, last: SHA_A });
    expect(slice(ID_A).commitSelection).toBeNull();

    store.getState().resetReviewSubrange();
    await vi.waitFor(() => {
      expect(slice(ID_A).selection).toEqual({ kind: "reviewRefs", base: "main", head: SHA_A });
    });
    expect(slice(ID_A).reviewSubrange).toBeNull();
    expect(slice(ID_A).brush).toEqual({ anchor: 0, focus: 1 });
  });
});
