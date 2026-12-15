import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import type { DiffResponse } from "../../../../shared/git";
import type { SessionSnapshot } from "../../../../shared/session";
import { MULTI_STATUS_PATCH } from "../../../../shared/diff/fixtures";
import { BRANCH_LIST, DIRTY_ENTRIES, makeBridge, SHA_A } from "../__fixtures__/bridge";
import {
  ID_A,
  ID_B,
  ID_C,
  store,
  slice,
  storedSession,
  hydrateWith,
  totalBridgeCalls,
  freshStorePerTest,
} from "../__fixtures__/review-store";

freshStorePerTest();

describe("session hydration", () => {
  it("derives the active session only; a second session derives once on first activation", async () => {
    const bridge = makeBridge({});
    await hydrateWith(bridge, {
      sessions: [
        storedSession(ID_A, "/repo-a"),
        storedSession(ID_B, "/repo-b"),
        storedSession(ID_C, "/repo-c"),
      ],
      activeSessionId: ID_B,
    });

    expect(store.getState().boot).toBe("ready");
    expect(bridge.getCommitLog).toHaveBeenCalledTimes(1);
    expect(bridge.getCommitLog).toHaveBeenCalledWith({ repoPath: "/repo-b", range: null });
    expect(bridge.listBranches).toHaveBeenCalledTimes(1);
    expect(bridge.getDiff).toHaveBeenCalledTimes(1);
    expect(slice(ID_B).diff.phase).toBe("loaded");
    expect(slice(ID_A).diff.phase).toBe("idle");
    expect(slice(ID_C).diff.phase).toBe("idle");

    store.getState().activateSession(ID_A);
    await vi.waitFor(() => {
      expect(slice(ID_A).diff.phase).toBe("loaded");
    });
    expect(bridge.getCommitLog).toHaveBeenCalledTimes(2);
    expect(bridge.getCommitLog).toHaveBeenLastCalledWith({ repoPath: "/repo-a", range: null });

    store.getState().activateSession(ID_B);
    store.getState().activateSession(ID_A);
    expect(bridge.getCommitLog).toHaveBeenCalledTimes(2);
    expect(bridge.listBranches).toHaveBeenCalledTimes(2);
    expect(bridge.getDiff).toHaveBeenCalledTimes(2);
  });

  it("hydration restores the picker's refs, file, and scroll into the slice", async () => {
    const bridge = makeBridge({});
    await hydrateWith(bridge, {
      sessions: [
        storedSession(ID_A, "/repo-a", {
          base: "main",
          head: "feature/x",
          commitSelection: { kind: "commitRangeWithUncommitted", first: SHA_A },
          selectedFilePath: "doomed.txt",
          scrollTop: 240,
        }),
      ],
      activeSessionId: ID_A,
    });

    const restored = slice(ID_A);
    expect(restored.base).toBe("main");
    expect(restored.head).toBe("feature/x");
    expect(restored.brush).toEqual({ anchor: 0, focus: 1 });
    expect(restored.selection).toEqual({ kind: "commitRangeWithUncommitted", first: SHA_A });
    expect(restored.scrollTop).toBe(240);
    expect(restored.selectedFilePath).toBe("doomed.txt");
    expect(restored.diff.phase).toBe("loaded");
  });

  it("switching away and back yields the identical slice with zero bridge calls", async () => {
    const bridge = makeBridge({});
    await hydrateWith(bridge, {
      sessions: [
        storedSession(ID_A, "/repo-a", {
          commitSelection: { kind: "commitRangeWithUncommitted", first: SHA_A },
          selectedFilePath: "notes.txt",
          base: "main",
          head: "feature/x",
        }),
        storedSession(ID_B, "/repo-b"),
      ],
      activeSessionId: ID_A,
    });
    const before = slice(ID_A);

    store.getState().activateSession(ID_B);
    await vi.waitFor(() => {
      expect(slice(ID_B).diff.phase).toBe("loaded");
    });
    expect(slice(ID_A)).toBe(before);

    const callsBeforeReturn = totalBridgeCalls(bridge);
    store.getState().activateSession(ID_A);

    expect(totalBridgeCalls(bridge)).toBe(callsBeforeReturn);
    const after = slice(ID_A);
    expect(after).toBe(before);
    expect(after.selection).toEqual({ kind: "commitRangeWithUncommitted", first: SHA_A });
    expect(after.brush).toEqual({ anchor: 0, focus: 1 });
    expect(after.base).toBe("main");
    expect(after.head).toBe("feature/x");
    expect(after.selectedFilePath).toBe("notes.txt");
  });

  it("a getDiff response resolving after a tab switch mutates only its originating slice", async () => {
    const bridge = makeBridge({});
    await hydrateWith(bridge, {
      sessions: [storedSession(ID_A, "/repo-a"), storedSession(ID_B, "/repo-b")],
      activeSessionId: ID_A,
    });
    let resolveDiff: (value: DiffResponse) => void = () => {};
    vi.mocked(bridge.getDiff).mockReturnValueOnce(
      new Promise<DiffResponse>((resolve) => {
        resolveDiff = resolve;
      }),
    );

    store.getState().applyBrush({ type: "extend", index: 1 });
    expect(slice(ID_A).diff.phase).toBe("loading");

    store.getState().activateSession(ID_B);
    await vi.waitFor(() => {
      expect(slice(ID_B).diff.phase).toBe("loaded");
    });
    const bDiff = slice(ID_B).diff;

    resolveDiff({ ok: true, value: { patch: MULTI_STATUS_PATCH } });
    await vi.waitFor(() => {
      expect(slice(ID_A).diff.phase).toBe("loaded");
    });

    expect(slice(ID_A).selection).toEqual({ kind: "commitRangeWithUncommitted", first: SHA_A });
    expect(slice(ID_B).diff).toBe(bDiff);
    expect(store.getState().activeSessionId).toBe(ID_B);
  });

  it("a failed derivation surfaces as a typed GitFailure in that session only", async () => {
    const bridge = makeBridge({
      getCommitLog: vi
        .fn()
        .mockImplementation(({ repoPath }: { repoPath: string }) =>
          Promise.resolve(
            repoPath === "/repo-b"
              ? { ok: false, failure: { code: "notARepo", path: repoPath } }
              : { ok: true, value: { entries: DIRTY_ENTRIES } },
          ),
        ),
    });
    await hydrateWith(bridge, {
      sessions: [storedSession(ID_A, "/repo-a"), storedSession(ID_B, "/repo-b")],
      activeSessionId: ID_A,
    });
    expect(slice(ID_A).diff.phase).toBe("loaded");

    store.getState().activateSession(ID_B);
    await vi.waitFor(() => {
      expect(slice(ID_B).log).toEqual({
        phase: "failed",
        failure: { code: "notARepo", path: "/repo-b" },
      });
    });
    expect(slice(ID_B).diff).toEqual({
      phase: "failed",
      failure: { code: "notARepo", path: "/repo-b" },
    });
    expect(slice(ID_A).log).toEqual({ phase: "loaded", entries: DIRTY_ENTRIES });
    expect(slice(ID_A).diff.phase).toBe("loaded");
  });

  it("a mode switch during first-activation derivation does not strand the session", async () => {
    let resolveLog: (value: unknown) => void = () => {};
    const bridge = makeBridge({
      getCommitLog: vi.fn().mockReturnValue(
        new Promise((resolve) => {
          resolveLog = resolve;
        }),
      ),
    });
    vi.mocked(bridge.listSessions).mockResolvedValue({
      sessions: [storedSession(ID_A, "/repo-a")],
      activeSessionId: ID_A,
    });
    vi.stubGlobal("window", { reviewer: bridge });
    store.setState({ boot: "pending" });
    const hydration = store.getState().hydrate();
    await vi.waitFor(() => {
      expect(slice(ID_A).log).toEqual({ phase: "loading" });
    });

    store.getState().setBase("main");

    resolveLog({ ok: true, value: { entries: DIRTY_ENTRIES } });
    await hydration;

    expect(slice(ID_A).log).toEqual({ phase: "loaded", entries: DIRTY_ENTRIES });
    expect(slice(ID_A).branches).toEqual({ phase: "loaded", list: BRANCH_LIST });
    await vi.waitFor(() => {
      expect(slice(ID_A).diff.phase).toBe("loaded");
    });
    expect(slice(ID_A).selection).toEqual({
      kind: "branches",
      base: "main",
      head: "feature/x",
    });
  });

  it("a persisted selection whose SHAs left the log degrades to the typed empty selection", async () => {
    const missingFirst = "d".repeat(40);
    const missingLast = "e".repeat(40);
    const bridge = makeBridge({});
    await hydrateWith(bridge, {
      sessions: [
        storedSession(ID_A, "/repo-a", {
          commitSelection: { kind: "commitRange", first: missingFirst, last: missingLast },
        }),
      ],
      activeSessionId: ID_A,
    });

    const restored = slice(ID_A);
    expect(restored.log).toEqual({ phase: "loaded", entries: DIRTY_ENTRIES });
    expect(restored.brush).toBeNull();
    expect(restored.selection).toBeNull();
    expect(restored.diff).toEqual({ phase: "empty" });
    expect(bridge.getDiff).not.toHaveBeenCalled();
    expect(restored.commitSelection).toEqual({
      kind: "commitRange",
      first: missingFirst,
      last: missingLast,
    });
  });

  it("boots a many-tab store deriving only the active session — no spawn stampede", async () => {
    const bridge = makeBridge({});
    const stored = Array.from({ length: 12 }, (_, index) =>
      storedSession(randomUUID(), `/repo-${index}`),
    );
    const activeSession = stored[6];
    const otherSession = stored[0];
    if (activeSession === undefined || otherSession === undefined) {
      throw new Error("fixture sessions missing");
    }
    await hydrateWith(bridge, { sessions: stored, activeSessionId: activeSession.id });

    expect(bridge.getCommitLog).toHaveBeenCalledTimes(1);
    expect(bridge.getCommitLog).toHaveBeenCalledWith({
      repoPath: activeSession.source.repo.path,
      range: null,
    });
    expect(bridge.listBranches).toHaveBeenCalledTimes(1);
    expect(bridge.getDiff).toHaveBeenCalledTimes(1);
    for (const session of stored) {
      expect(slice(session.id).diff.phase).toBe(session === activeSession ? "loaded" : "idle");
    }

    store.getState().activateSession(otherSession.id);
    await vi.waitFor(() => {
      expect(slice(otherSession.id).diff.phase).toBe("loaded");
    });
    expect(bridge.getCommitLog).toHaveBeenCalledTimes(2);
    expect(bridge.getCommitLog).toHaveBeenLastCalledWith({
      repoPath: otherSession.source.repo.path,
      range: null,
    });
    expect(bridge.getDiff).toHaveBeenCalledTimes(2);
  });

  it("a deleted branch ref surfaces as unknownRevision on restore, in that tab only", async () => {
    const bridge = makeBridge({
      getDiff: vi
        .fn()
        .mockImplementation(({ repoPath }: { repoPath: string }) =>
          Promise.resolve(
            repoPath === "/repo-b"
              ? { ok: false, failure: { code: "unknownRevision" } }
              : { ok: true, value: { patch: MULTI_STATUS_PATCH } },
          ),
        ),
    });
    await hydrateWith(bridge, {
      sessions: [
        storedSession(ID_A, "/repo-a", { base: "main", head: "feature/x" }),
        storedSession(ID_B, "/repo-b", { base: "main", head: "feature/gone" }),
      ],
      activeSessionId: ID_B,
    });

    await vi.waitFor(() => {
      expect(slice(ID_B).diff).toEqual({ phase: "failed", failure: { code: "unknownRevision" } });
    });

    store.getState().activateSession(ID_A);
    await vi.waitFor(() => {
      expect(slice(ID_A).diff.phase).toBe("loaded");
    });
    expect(store.getState().sessions[ID_B]).toBeDefined();
  });

  it("recovers the active tab when a salvaged store kept sessions but nulled the pointer", async () => {
    const bridge = makeBridge({});
    await hydrateWith(bridge, {
      sessions: [storedSession(ID_A, "/repo-a"), storedSession(ID_B, "/repo-b")],
      activeSessionId: null,
    });

    expect(store.getState().activeSessionId).toBe(ID_A);
    expect(slice(ID_A).diff.phase).toBe("loaded");
    expect(slice(ID_B).diff.phase).toBe("idle");
    expect(bridge.getCommitLog).toHaveBeenCalledTimes(1);
    expect(bridge.getCommitLog).toHaveBeenCalledWith({ repoPath: "/repo-a", range: null });

    store.getState().flushWriteBacks();
    expect(bridge.setActiveSession).toHaveBeenCalledWith({ id: ID_A });
  });

  it("keeps a review pushed mid-hydration instead of losing it to the boot snapshot", async () => {
    const bridge = makeBridge({});
    let resolveBootList: (snapshot: SessionSnapshot) => void = () => {};
    vi.mocked(bridge.listSessions)
      .mockImplementationOnce(
        () =>
          new Promise<SessionSnapshot>((resolve) => {
            resolveBootList = resolve;
          }),
      )
      .mockResolvedValue({
        sessions: [storedSession(ID_A, "/repo-a"), storedSession(ID_B, "/repo-b")],
        activeSessionId: ID_B,
      });
    vi.stubGlobal("window", { reviewer: bridge });
    store.setState({ boot: "pending" });

    const hydration = store.getState().hydrate();
    const sync = store.getState().syncSessions();
    resolveBootList({ sessions: [storedSession(ID_A, "/repo-a")], activeSessionId: ID_A });
    await Promise.all([hydration, sync]);

    expect(Object.keys(store.getState().sessions)).toEqual([ID_A, ID_B]);
    expect(store.getState().tabs).toEqual([
      { kind: "session", id: ID_A },
      { kind: "session", id: ID_B },
    ]);
    expect(store.getState().activeSessionId).toBe(ID_B);
    expect(store.getState().boot).toBe("ready");
    expect(bridge.listSessions).toHaveBeenCalledTimes(2);
    expect(slice(ID_B).diff.phase).toBe("loaded");
    expect(slice(ID_A).log).toEqual({ phase: "loaded", entries: DIRTY_ENTRIES });
    expect(slice(ID_A).diff.phase).toBe("loaded");
  });
});
