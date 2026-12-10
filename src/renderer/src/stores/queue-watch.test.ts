import { afterEach, describe, expect, it, vi } from "vitest";
import { githubPullRequestOf, pullRequestKey } from "../../../shared/pull-request";
import type { QueueWatchStatus } from "../../../shared/queue-watch-ipc";
import { QUEUE_WATCH_OFF, stubBridge } from "./__fixtures__/bridge";
import { createQueueWatchStore } from "./queue-watch";

// The background check's store under the store rules (one ask at a time, an answer a newer ask
// replaced dropped), and the marks: what was unseen when the reader looked, kept for the visit.

const API = githubPullRequestOf({ owner: "acme", repo: "api" }, 91);
const WIDGET = githubPullRequestOf({ owner: "acme", repo: "widget" }, 482);
const ON: QueueWatchStatus = {
  ...QUEUE_WATCH_OFF,
  every: "10m",
  delivery: { kind: "dock" },
  lastCheck: "2026-12-10T10:00:00.000Z",
};
const TOLD: QueueWatchStatus = { ...ON, unseen: [API, WIDGET] };

afterEach(() => {
  vi.unstubAllGlobals();
});

function held<Value>(): { promise: Promise<Value>; settle: (value: Value) => void } {
  let settle: (value: Value) => void = () => {};
  const promise = new Promise<Value>((resolve) => {
    settle = resolve;
  });
  return { promise, settle };
}

describe("load", () => {
  it("keeps main's status", async () => {
    stubBridge({ getQueueWatchStatus: vi.fn().mockResolvedValue(ON) });
    const store = createQueueWatchStore();
    await store.getState().load();
    expect(store.getState().status).toEqual(ON);
  });

  it("asks once more after the ask out, however many were made meanwhile", async () => {
    const first = held<QueueWatchStatus>();
    const ask = vi.fn().mockReturnValueOnce(first.promise).mockResolvedValue(TOLD);
    stubBridge({ getQueueWatchStatus: ask });
    const store = createQueueWatchStore();
    const out = store.getState().load();
    const second = store.getState().load();
    const third = store.getState().load();
    expect(ask).toHaveBeenCalledTimes(1);
    first.settle(ON);
    await Promise.all([out, second, third]);
    expect(ask).toHaveBeenCalledTimes(2);
    expect(store.getState().status).toEqual(TOLD);
  });

  it("keeps the last status when the call fails", async () => {
    stubBridge({ getQueueWatchStatus: vi.fn().mockRejectedValue(new Error("gone")) });
    vi.spyOn(console, "error").mockImplementation(() => {});
    const store = createQueueWatchStore();
    store.setState({ status: ON });
    await store.getState().load();
    expect(store.getState().status).toEqual(ON);
  });
});

describe("seen", () => {
  it("marks what was unseen as the reader looked, and keeps main's answer", async () => {
    const bridge = stubBridge({ markQueueWatchSeen: vi.fn().mockResolvedValue(ON) });
    const store = createQueueWatchStore();
    store.setState({ status: TOLD });
    await store.getState().seen();
    expect(bridge.markQueueWatchSeen).toHaveBeenCalledTimes(1);
    expect(store.getState().status).toEqual(ON);
    expect([...store.getState().marked]).toEqual([pullRequestKey(API), pullRequestKey(WIDGET)]);
  });

  it("adds to the marks of the visit rather than replacing them", async () => {
    stubBridge({ markQueueWatchSeen: vi.fn().mockResolvedValue(ON) });
    const store = createQueueWatchStore();
    store.setState({ status: { ...ON, unseen: [API] } });
    await store.getState().seen();
    store.setState({ status: { ...ON, unseen: [WIDGET] } });
    await store.getState().seen();
    expect([...store.getState().marked]).toEqual([pullRequestKey(API), pullRequestKey(WIDGET)]);
  });

  it("drops the answer of a load that a seen replaced, so the unseen do not come back", async () => {
    const loading = held<QueueWatchStatus>();
    stubBridge({
      getQueueWatchStatus: vi.fn().mockReturnValue(loading.promise),
      markQueueWatchSeen: vi.fn().mockResolvedValue(ON),
    });
    const store = createQueueWatchStore();
    store.setState({ status: TOLD });
    const load = store.getState().load();
    await store.getState().seen();
    loading.settle(TOLD);
    await load;
    expect(store.getState().status).toEqual(ON);
  });
});

describe("the visit", () => {
  it("takes one row's mark away when its Review is pressed", () => {
    const store = createQueueWatchStore();
    store.setState({ marked: new Set([pullRequestKey(API), pullRequestKey(WIDGET)]) });
    store.getState().unmark(API);
    expect([...store.getState().marked]).toEqual([pullRequestKey(WIDGET)]);
  });

  it("takes every mark away, and a pending reveal, when the reader leaves the start page", () => {
    const store = createQueueWatchStore();
    store.setState({ marked: new Set([pullRequestKey(API)]), revealPending: true });
    store.getState().endVisit();
    expect(store.getState().marked.size).toBe(0);
    expect(store.getState().revealPending).toBe(false);
  });

  it("holds a reveal until the row is scrolled into view", () => {
    const store = createQueueWatchStore();
    store.getState().askReveal();
    expect(store.getState().revealPending).toBe(true);
    store.getState().revealDone();
    expect(store.getState().revealPending).toBe(false);
  });
});
