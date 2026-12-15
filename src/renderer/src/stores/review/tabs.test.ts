import { describe, expect, it, vi } from "vitest";
import { makeBridge, stubBridge, SESSION_ID } from "../__fixtures__/bridge";
import { WRITE_BACK_DEBOUNCE_MS } from "../review";
import {
  ID_A,
  ID_B,
  ID_C,
  store,
  active,
  slice,
  openFixtureRepo,
  storedSession,
  refsReviewSession,
  hydrateWith,
  freshStorePerTest,
} from "../__fixtures__/review-store";

freshStorePerTest();

describe("session lifecycle", () => {
  it("closing the active tab activates the right neighbor and deletes the session via the bridge", async () => {
    const bridge = makeBridge({});
    await hydrateWith(bridge, {
      sessions: [
        storedSession(ID_A, "/repo-a"),
        storedSession(ID_B, "/repo-b"),
        storedSession(ID_C, "/repo-c"),
      ],
      activeSessionId: ID_B,
    });

    store.getState().closeSession();

    expect(bridge.deleteSession).toHaveBeenCalledWith({ id: ID_B });
    expect(store.getState().sessions[ID_B]).toBeUndefined();
    expect(store.getState().activeSessionId).toBe(ID_C);
    await vi.waitFor(() => {
      expect(slice(ID_C).diff.phase).toBe("loaded");
    });
  });

  it("closing the rightmost active tab falls back to the left neighbor", async () => {
    const bridge = makeBridge({});
    await hydrateWith(bridge, {
      sessions: [storedSession(ID_A, "/repo-a"), storedSession(ID_B, "/repo-b")],
      activeSessionId: ID_B,
    });

    store.getState().closeSession(ID_B);

    expect(store.getState().activeSessionId).toBe(ID_A);
  });

  it("closing the last tab lands on the empty state", async () => {
    const bridge = makeBridge({});
    await hydrateWith(bridge, {
      sessions: [storedSession(ID_A, "/repo-a")],
      activeSessionId: ID_A,
    });

    store.getState().closeSession();

    expect(store.getState().boot).toBe("ready");
    expect(store.getState().sessions).toEqual({});
    expect(store.getState().activeSessionId).toBeNull();
    expect(bridge.deleteSession).toHaveBeenCalledWith({ id: ID_A });
  });

  it("closing a background tab leaves the active slice and pointer untouched", async () => {
    const bridge = makeBridge({});
    await hydrateWith(bridge, {
      sessions: [storedSession(ID_A, "/repo-a"), storedSession(ID_B, "/repo-b")],
      activeSessionId: ID_A,
    });
    const activeBefore = slice(ID_A);

    store.getState().closeSession(ID_B);

    expect(bridge.deleteSession).toHaveBeenCalledWith({ id: ID_B });
    expect(store.getState().activeSessionId).toBe(ID_A);
    expect(slice(ID_A)).toBe(activeBefore);
    expect(bridge.setActiveSession).not.toHaveBeenCalled();
  });

  it("a write-back pending for a closed session is flushed before the delete, not dropped", async () => {
    vi.useFakeTimers();
    const bridge = makeBridge({});
    await openFixtureRepo(bridge);

    store.getState().setScrollTop(300);
    store.getState().closeSession();

    expect(bridge.updateSession).toHaveBeenCalledTimes(1);
    expect(bridge.updateSession).toHaveBeenCalledWith(
      expect.objectContaining({ id: SESSION_ID, scrollTop: 300 }),
    );
    expect(bridge.deleteSession).toHaveBeenCalledWith({ id: SESSION_ID });

    await vi.advanceTimersByTimeAsync(WRITE_BACK_DEBOUNCE_MS);
    expect(bridge.updateSession).toHaveBeenCalledTimes(1);
  });

  it("opening a repo already open as a tab re-activates that tab instead of duplicating it", async () => {
    const bridge = makeBridge({});
    await hydrateWith(bridge, {
      sessions: [storedSession(ID_A, "/repo-a"), storedSession(ID_B, "/repo-b")],
      activeSessionId: ID_B,
    });
    vi.mocked(bridge.openRepo).mockResolvedValue({
      ok: true,
      value: { kind: "opened", repo: { path: "/repo-a", name: "repo-a" } },
    });

    await store.getState().openRepository();

    expect(bridge.createSession).not.toHaveBeenCalled();
    expect(store.getState().activeSessionId).toBe(ID_A);
    expect(Object.keys(store.getState().sessions)).toEqual([ID_A, ID_B]);
    await vi.waitFor(() => {
      expect(slice(ID_A).diff.phase).toBe("loaded");
    });
  });

  it("a duplicate open clears a lingering open failure", async () => {
    const bridge = makeBridge({});
    await openFixtureRepo(bridge);
    store.setState({ openFailure: { code: "gitMissing" } });

    await store.getState().openRepository();

    expect(store.getState().openFailure).toBeNull();
    expect(bridge.createSession).toHaveBeenCalledTimes(1);
  });

  it("⌘n ordinals are positional and ⌘9 is the last tab", async () => {
    const bridge = makeBridge({});
    await hydrateWith(bridge, {
      sessions: [
        storedSession(ID_A, "/repo-a"),
        storedSession(ID_B, "/repo-b"),
        storedSession(ID_C, "/repo-c"),
      ],
      activeSessionId: ID_A,
    });

    store.getState().activateTabByOrdinal(2);
    expect(store.getState().activeSessionId).toBe(ID_B);

    store.getState().activateTabByOrdinal(9);
    expect(store.getState().activeSessionId).toBe(ID_C);

    store.getState().activateTabByOrdinal(7);
    expect(store.getState().activeSessionId).toBe(ID_C);
  });

  it("⌃Tab cycles forward and ⌃⇧Tab backward, wrapping at both ends", async () => {
    const bridge = makeBridge({});
    await hydrateWith(bridge, {
      sessions: [
        storedSession(ID_A, "/repo-a"),
        storedSession(ID_B, "/repo-b"),
        storedSession(ID_C, "/repo-c"),
      ],
      activeSessionId: ID_C,
    });

    store.getState().cycleActiveSession("next");
    expect(store.getState().activeSessionId).toBe(ID_A);

    store.getState().cycleActiveSession("previous");
    expect(store.getState().activeSessionId).toBe(ID_C);

    store.getState().cycleActiveSession("previous");
    expect(store.getState().activeSessionId).toBe(ID_B);
  });
});

describe("start tabs", () => {
  const startIds = (): string[] =>
    store
      .getState()
      .tabs.filter((stop) => stop.kind === "start")
      .map((stop) => stop.id);

  const strip = (): string[] => store.getState().tabs.map((stop) => `${stop.kind}:${stop.id}`);

  it("goes up over the active session without disturbing it", async () => {
    const bridge = makeBridge({});
    await hydrateWith(bridge, {
      sessions: [storedSession(ID_A, "/repo-a")],
      activeSessionId: ID_A,
    });
    const openBefore = slice(ID_A);

    store.getState().openStartTab();

    expect(store.getState().activeStartTabId).not.toBeNull();
    expect(store.getState().activeSessionId).toBe(ID_A);
    expect(slice(ID_A)).toBe(openBefore);
  });

  it("gives a new tab on every press, at the end of the strip", async () => {
    const bridge = makeBridge({});
    await hydrateWith(bridge, {
      sessions: [storedSession(ID_A, "/repo-a")],
      activeSessionId: ID_A,
    });

    store.getState().openStartTab();
    store.getState().openStartTab();
    store.getState().openStartTab();

    const ids = startIds();
    expect(ids).toHaveLength(3);
    expect(new Set(ids).size).toBe(3);
    expect(strip()).toEqual([`session:${ID_A}`, ...ids.map((id) => `start:${id}`)]);
    expect(store.getState().activeStartTabId).toBe(ids.at(-1));
  });

  it("is the whole strip on a machine with no sessions", () => {
    store.getState().openStartTab();
    expect(strip()).toEqual([`start:${startIds()[0]}`]);
  });

  it("stays in the strip when another tab is activated — switching is not closing", async () => {
    const bridge = makeBridge({});
    await hydrateWith(bridge, {
      sessions: [storedSession(ID_A, "/repo-a"), storedSession(ID_B, "/repo-b")],
      activeSessionId: ID_A,
    });

    store.getState().openStartTab();
    const [start] = startIds();
    store.getState().activateSession(ID_B);

    expect(store.getState().activeStartTabId).toBeNull();
    expect(startIds()).toEqual([start]);

    store.getState().activateStartTab(start as string);
    expect(store.getState().activeStartTabId).toBe(start);
  });

  it("refuses to focus a tab that is not in the strip", () => {
    store.getState().activateStartTab("start-does-not-exist");
    expect(store.getState().activeStartTabId).toBeNull();
  });

  it("is what ⌘W closes while it is focused — the session behind it survives", async () => {
    const bridge = makeBridge({});
    await hydrateWith(bridge, {
      sessions: [storedSession(ID_A, "/repo-a")],
      activeSessionId: ID_A,
    });
    store.getState().openStartTab();

    store.getState().closeSession();

    expect(startIds()).toEqual([]);
    expect(store.getState().activeStartTabId).toBeNull();
    expect(store.getState().sessions[ID_A]).toBeDefined();
    expect(bridge.deleteSession).not.toHaveBeenCalled();
  });

  it("hands the keyboard to its neighbour when the focused one closes", async () => {
    const bridge = makeBridge({});
    await hydrateWith(bridge, {
      sessions: [storedSession(ID_A, "/repo-a"), storedSession(ID_B, "/repo-b")],
      activeSessionId: ID_A,
    });
    store.getState().openStartTab();
    const [start] = startIds();

    store.getState().closeStartTab(start as string);

    expect(store.getState().activeStartTabId).toBeNull();
    expect(store.getState().activeSessionId).toBe(ID_B);
  });

  it("stays put when a background tab of either kind is closed", async () => {
    const bridge = makeBridge({});
    await hydrateWith(bridge, {
      sessions: [storedSession(ID_A, "/repo-a"), storedSession(ID_B, "/repo-b")],
      activeSessionId: ID_A,
    });
    store.getState().openStartTab();
    store.getState().openStartTab();
    const [first, second] = startIds();

    store.getState().closeSession(ID_B);
    expect(store.getState().activeStartTabId).toBe(second);

    store.getState().closeStartTab(first as string);
    expect(startIds()).toEqual([second]);
    expect(store.getState().activeStartTabId).toBe(second);
    expect(bridge.deleteSession).toHaveBeenCalledWith({ id: ID_B });
  });

  it("survives the last session closing — a strip of one start tab is still a strip", async () => {
    const bridge = makeBridge({});
    await hydrateWith(bridge, {
      sessions: [storedSession(ID_A, "/repo-a")],
      activeSessionId: ID_A,
    });
    store.getState().openStartTab();
    const [start] = startIds();

    store.getState().closeSession(ID_A);

    expect(strip()).toEqual([`start:${start}`]);
  });

  it("is a stop ⌃Tab steps onto and off, wrapping like any other", async () => {
    const bridge = makeBridge({});
    await hydrateWith(bridge, {
      sessions: [storedSession(ID_A, "/repo-a"), storedSession(ID_B, "/repo-b")],
      activeSessionId: ID_B,
    });
    store.getState().openStartTab();
    const [start] = startIds();

    store.getState().cycleActiveSession("next");
    expect(store.getState().activeStartTabId).toBeNull();
    expect(store.getState().activeSessionId).toBe(ID_A);

    store.getState().cycleActiveSession("previous");
    expect(store.getState().activeStartTabId).toBe(start);
  });

  it("answers the ⌘-digit for its own position, and ⌘9 when it is last", async () => {
    const bridge = makeBridge({});
    await hydrateWith(bridge, {
      sessions: [storedSession(ID_A, "/repo-a"), storedSession(ID_B, "/repo-b")],
      activeSessionId: ID_A,
    });
    store.getState().openStartTab();
    const [start] = startIds();

    store.getState().activateTabByOrdinal(9);
    expect(store.getState().activeStartTabId).toBe(start);

    store.getState().activateTabByOrdinal(2);
    expect(store.getState().activeStartTabId).toBeNull();
    expect(store.getState().activeSessionId).toBe(ID_B);

    store.getState().activateTabByOrdinal(3);
    expect(store.getState().activeStartTabId).toBe(start);
  });

  it("drags anywhere in the strip, and only the session order reaches main", async () => {
    const bridge = makeBridge({});
    await hydrateWith(bridge, {
      sessions: [storedSession(ID_A, "/repo-a"), storedSession(ID_B, "/repo-b")],
      activeSessionId: ID_A,
    });
    store.getState().openStartTab();
    const [start] = startIds();

    store.getState().reorderTabs([
      { kind: "session", id: ID_A },
      { kind: "start", id: start as string },
      { kind: "session", id: ID_B },
    ]);

    expect(strip()).toEqual([`session:${ID_A}`, `start:${start}`, `session:${ID_B}`]);
    expect(bridge.reorderSessions).toHaveBeenCalledWith({ ids: [ID_A, ID_B] });
  });

  it("is replaced in place by the review opened from it", async () => {
    const bridge = makeBridge({
      openReviewByPath: vi.fn().mockResolvedValue({
        ok: true,
        value: { kind: "opened", sessionId: ID_C },
      }),
    });
    await hydrateWith(bridge, {
      sessions: [storedSession(ID_A, "/repo-a"), storedSession(ID_B, "/repo-b")],
      activeSessionId: ID_A,
    });
    store.getState().openStartTab();
    const [start] = startIds();
    store.getState().reorderTabs([
      { kind: "session", id: ID_A },
      { kind: "start", id: start as string },
      { kind: "session", id: ID_B },
    ]);
    vi.mocked(bridge.listSessions).mockResolvedValue({
      sessions: [
        storedSession(ID_A, "/repo-a"),
        storedSession(ID_B, "/repo-b"),
        storedSession(ID_C, "/repo-c"),
      ],
      activeSessionId: ID_C,
    });

    await store.getState().openReviewByPath("/abs/x.reviewer.json");

    expect(strip()).toEqual([`session:${ID_A}`, `session:${ID_C}`, `session:${ID_B}`]);
    expect(store.getState().activeStartTabId).toBeNull();
    expect(store.getState().activeSessionId).toBe(ID_C);
  });

  it("is replaced in place by the repository opened from it", async () => {
    stubBridge({});
    store.getState().openStartTab();
    const [start] = startIds();

    await store.getState().openRepository();

    const opened = store.getState().activeSessionId;
    expect(opened).not.toBeNull();
    expect(strip()).toEqual([`session:${opened}`]);
    expect(startIds()).not.toContain(start);
    expect(store.getState().activeStartTabId).toBeNull();
  });

  it("is spent even when the repository it opened was already in a tab", async () => {
    const bridge = makeBridge({});
    await openFixtureRepo(bridge);
    const first = store.getState().activeSessionId;
    store.getState().openStartTab();

    await store.getState().openRepository();

    expect(store.getState().activeSessionId).toBe(first);
    expect(startIds()).toEqual([]);
  });

  it("pulses the plain tab it landed on, and again when asked again", async () => {
    const bridge = makeBridge({});
    await openFixtureRepo(bridge);
    const first = store.getState().activeSessionId;
    expect(store.getState().revealedSession).toBeNull();

    await store.getState().openRepository();
    const once = store.getState().revealedSession;
    await store.getState().openRepository();
    const twice = store.getState().revealedSession;

    expect(once?.id).toBe(first);
    expect(twice?.id).toBe(first);
    expect(twice?.nonce).not.toBe(once?.nonce);
  });

  it("opens a plain session beside a review of the same repository", async () => {
    const bridge = makeBridge({});
    await hydrateWith(bridge, {
      sessions: [refsReviewSession(ID_A, "/repo", "main", "feature")],
      activeSessionId: ID_A,
    });

    await store.getState().openRepository();

    const state = store.getState();
    expect(bridge.createSession).toHaveBeenCalledTimes(1);
    expect(Object.keys(state.sessions)).toHaveLength(2);
    expect(state.activeSessionId).not.toBe(ID_A);
    expect(active().reviewOrigin).toBeNull();
    expect(active().repo.path).toBe("/repo");
    expect(state.revealedSession).toBeNull();
  });

  it("takes the review that arrives from the CLI while it is focused", async () => {
    const bridge = makeBridge({});
    await hydrateWith(bridge, {
      sessions: [storedSession(ID_A, "/repo-a")],
      activeSessionId: ID_A,
    });
    store.getState().openStartTab();

    vi.mocked(bridge.listSessions).mockResolvedValue({
      sessions: [storedSession(ID_A, "/repo-a"), storedSession(ID_B, "/repo-b")],
      activeSessionId: ID_B,
    });
    await store.getState().syncSessions();

    expect(strip()).toEqual([`session:${ID_A}`, `session:${ID_B}`]);
    expect(store.getState().activeStartTabId).toBeNull();
    expect(store.getState().activeSessionId).toBe(ID_B);
  });

  it("survives a review arriving while the reader is on another tab", async () => {
    const bridge = makeBridge({});
    await hydrateWith(bridge, {
      sessions: [storedSession(ID_A, "/repo-a")],
      activeSessionId: ID_A,
    });
    store.getState().openStartTab();
    const [start] = startIds();
    store.getState().activateSession(ID_A);

    vi.mocked(bridge.listSessions).mockResolvedValue({
      sessions: [storedSession(ID_A, "/repo-a"), storedSession(ID_B, "/repo-b")],
      activeSessionId: ID_B,
    });
    await store.getState().syncSessions();

    expect(startIds()).toEqual([start]);
    expect(store.getState().activeStartTabId).toBeNull();
  });

  it("stays focused through a re-list that changes nothing", async () => {
    const bridge = makeBridge({});
    await hydrateWith(bridge, {
      sessions: [storedSession(ID_A, "/repo-a")],
      activeSessionId: ID_A,
    });
    store.getState().openStartTab();
    const [start] = startIds();

    await store.getState().syncSessions();

    expect(store.getState().activeStartTabId).toBe(start);
    expect(startIds()).toEqual([start]);
  });
});
