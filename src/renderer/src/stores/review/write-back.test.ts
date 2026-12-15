import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createScrollCapture, SCROLL_CAPTURE_DEBOUNCE_MS } from "../../lib/scroll";
import { makeBridge, SESSION_ID } from "../__fixtures__/bridge";
import { createSessionSlice, WRITE_BACK_DEBOUNCE_MS } from "../review";
import {
  ID_A,
  ID_B,
  DERIVED,
  store,
  active,
  slice,
  openFixtureRepo,
  storedSession,
  hydrateWith,
  freshStorePerTest,
} from "../__fixtures__/review-store";

freshStorePerTest();

describe("setSlice's structural no-op guard", () => {
  beforeEach(() => {
    const seeded = createSessionSlice(
      { id: SESSION_ID, repo: { path: "/repo", name: "repo" } },
      {
        ...DERIVED,
        diff: { phase: "loading" },
        selectedFilePath: "greet.ts",
        scrollTop: 40,
      },
    );
    store.setState({
      boot: "ready",
      sessions: { [SESSION_ID]: seeded },
      activeSessionId: SESSION_ID,
      tabs: [{ kind: "session", id: SESSION_ID }],
    });
  });

  it("re-selecting the already-selected file is a fresh scroll request, not a no-op", () => {
    const before = store.getState().sessions;
    store.getState().selectFile("greet.ts");
    expect(store.getState().sessions).not.toBe(before);
    expect(active().pendingScroll).toEqual({ kind: "file", path: "greet.ts" });
  });

  it("selecting a different file still writes", () => {
    const before = store.getState().sessions;
    store.getState().selectFile("other.ts");
    expect(store.getState().sessions).not.toBe(before);
    expect(active().selectedFilePath).toBe("other.ts");
  });

  it("re-reporting the same scroll position leaves the sessions record untouched", () => {
    const before = store.getState().sessions;
    store.getState().setScrollTop(40);
    expect(store.getState().sessions).toBe(before);
  });

  it("a genuinely new scroll position still writes", () => {
    const before = store.getState().sessions;
    store.getState().setScrollTop(80);
    expect(store.getState().sessions).not.toBe(before);
    expect(active().scrollTop).toBe(80);
  });
});

describe("debounced write-back", () => {
  it("mutating a slice schedules exactly one debounced sessions:update carrying inputs only", async () => {
    vi.useFakeTimers();
    const bridge = makeBridge({});
    await openFixtureRepo(bridge);

    store.getState().setBase("main");
    store.getState().swapBranches();
    expect(bridge.updateSession).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(WRITE_BACK_DEBOUNCE_MS);

    expect(bridge.updateSession).toHaveBeenCalledTimes(1);
    expect(bridge.updateSession).toHaveBeenCalledWith({
      id: SESSION_ID,
      source: { kind: "local", repo: { path: "/repo", name: "repo" } },
      base: "feature/x",
      head: "main",
      commitSelection: { kind: "uncommitted" },
      selectedFilePath: "added.txt",
      scrollTop: 0,
      comments: [],
      layers: [],
      overview: null,
      reviewDiff: null,
      reviewSubrange: null,
      reviewOrigin: null,
      reviewPath: null,
      readFiles: {},
      collapsedFiles: [],
      foldsSeeded: true,
      readTotal: 6,
      resolvedComments: {},
    });
  });

  it("a mutation followed immediately by the quit flush reaches sessions:update", async () => {
    const bridge = makeBridge({});
    await openFixtureRepo(bridge);

    store.getState().setScrollTop(120);
    store.getState().setBase("main");
    expect(bridge.updateSession).not.toHaveBeenCalled();

    store.getState().flushWriteBacks();

    expect(bridge.updateSession).toHaveBeenCalledTimes(1);
    expect(bridge.updateSession).toHaveBeenCalledWith(
      expect.objectContaining({ id: SESSION_ID, base: "main", scrollTop: 120 }),
    );

    store.getState().flushWriteBacks();
    expect(bridge.updateSession).toHaveBeenCalledTimes(1);
  });

  it("tab switches coalesce into one debounced set-active carrying the final id", async () => {
    const bridge = makeBridge({});
    await hydrateWith(bridge, {
      sessions: [storedSession(ID_A, "/repo-a"), storedSession(ID_B, "/repo-b")],
      activeSessionId: ID_A,
    });

    store.getState().activateSession(ID_B);
    store.getState().activateSession(ID_A);
    store.getState().activateSession(ID_B);
    expect(bridge.setActiveSession).not.toHaveBeenCalled();

    store.getState().flushWriteBacks();

    expect(bridge.setActiveSession).toHaveBeenCalledTimes(1);
    expect(bridge.setActiveSession).toHaveBeenCalledWith({ id: ID_B });
  });

  it("a discarded store goes quiet: cancel drops both pending writes rather than sending them", async () => {
    vi.useFakeTimers();
    const bridge = makeBridge({});
    await hydrateWith(bridge, {
      sessions: [storedSession(ID_A, "/repo-a"), storedSession(ID_B, "/repo-b")],
      activeSessionId: ID_A,
    });
    store.getState().activateSession(ID_B);
    store.getState().setScrollTop(120);

    store.getState().cancelWriteBacks();
    await vi.advanceTimersByTimeAsync(WRITE_BACK_DEBOUNCE_MS);

    expect(bridge.updateSession).not.toHaveBeenCalled();
    expect(bridge.setActiveSession).not.toHaveBeenCalled();

    store.getState().setScrollTop(300);
    await vi.advanceTimersByTimeAsync(WRITE_BACK_DEBOUNCE_MS);
    expect(bridge.updateSession).toHaveBeenCalledTimes(1);
    expect(bridge.updateSession).toHaveBeenCalledWith(
      expect.objectContaining({ id: ID_B, scrollTop: 300 }),
    );
  });
});

describe("scroll capture into the owning slice", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("a debounced scroll burst lands as one final position in the scrolling session's slice", async () => {
    const bridge = makeBridge({});
    await hydrateWith(bridge, {
      sessions: [storedSession(ID_A, "/repo-a"), storedSession(ID_B, "/repo-b")],
      activeSessionId: ID_A,
    });
    const capture = createScrollCapture((top) => store.getState().setScrollTop(top, ID_A));

    capture.notify(400);
    capture.notify(900);
    capture.notify(1500);
    expect(slice(ID_A).scrollTop).toBe(0);

    await vi.advanceTimersByTimeAsync(SCROLL_CAPTURE_DEBOUNCE_MS);

    expect(slice(ID_A).scrollTop).toBe(1500);
    expect(slice(ID_B).scrollTop).toBe(0);
  });

  it("flush captures the last position before a switch without waiting out the debounce", async () => {
    const bridge = makeBridge({});
    await hydrateWith(bridge, {
      sessions: [storedSession(ID_A, "/repo-a")],
      activeSessionId: ID_A,
    });
    const capture = createScrollCapture((top) => store.getState().setScrollTop(top, ID_A));

    capture.notify(760);
    capture.flush();

    expect(slice(ID_A).scrollTop).toBe(760);
  });
});
