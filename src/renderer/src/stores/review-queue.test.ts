import { afterEach, describe, expect, it, vi } from "vitest";
import type { GitHubQueue, GitHubQueueResponse } from "../../../shared/github-ipc";
import { githubPullRequestOf } from "../../../shared/pull-request";
import { stubBridge } from "./__fixtures__/bridge";
import { createReviewQueueStore, QUEUE_FRESH_MS } from "./review-queue";

// The review queue's store under the facts store's rules: asked when due and on Refresh, one ask
// at a time, a loaded answer kept through a refresh that fails, and one login's answer never kept
// for another.

const AT = 1_700_000_000_000;
const QUEUE: GitHubQueue = {
  items: [
    {
      pullRequest: githubPullRequestOf({ owner: "acme", repo: "widget" }, 482),
      title: "Use websockets for the queue",
      author: "sam",
      draft: false,
      updatedAt: "2026-12-08T10:00:00Z",
      base: "main",
      head: "a".repeat(40),
      requested: true,
      mine: null,
    },
  ],
  total: 1,
};
const LOADED: GitHubQueueResponse = { ok: true, value: QUEUE };

afterEach(() => {
  vi.unstubAllGlobals();
});

/** A promise and the function that settles it, for an answer a test holds back. */
function held<Value>(): { promise: Promise<Value>; settle: (value: Value) => void } {
  let settle: (value: Value) => void = () => {};
  const promise = new Promise<Value>((resolve) => {
    settle = resolve;
  });
  return { promise, settle };
}

describe("the review queue store", () => {
  it("asks once, and not again on entering while the answer is under a minute old", async () => {
    const bridge = stubBridge({ getGitHubReviewQueue: vi.fn().mockResolvedValue(LOADED) });
    let clock = AT;
    const store = createReviewQueueStore(() => clock);
    await store.getState().load("sam");
    clock = AT + QUEUE_FRESH_MS - 1;
    await store.getState().load("sam");
    expect(bridge.getGitHubReviewQueue).toHaveBeenCalledTimes(1);
    expect(bridge.getGitHubReviewQueue).toHaveBeenCalledWith({});
    expect(store.getState().entry).toEqual({
      login: "sam",
      queue: { phase: "loaded", value: QUEUE, fetchedAt: AT },
    });
    clock = AT + QUEUE_FRESH_MS;
    await store.getState().load("sam");
    expect(bridge.getGitHubReviewQueue).toHaveBeenCalledTimes(2);
  });

  it("asks past main's memo on Refresh, however fresh the answer", async () => {
    const bridge = stubBridge({ getGitHubReviewQueue: vi.fn().mockResolvedValue(LOADED) });
    const store = createReviewQueueStore(() => AT);
    await store.getState().load("sam");
    await store.getState().refresh("sam");
    expect(bridge.getGitHubReviewQueue).toHaveBeenLastCalledWith({ fresh: true });
    expect(bridge.getGitHubReviewQueue).toHaveBeenCalledTimes(2);
  });

  it("asks one at a time", async () => {
    const answer = held<GitHubQueueResponse>();
    const bridge = stubBridge({ getGitHubReviewQueue: vi.fn().mockReturnValue(answer.promise) });
    const store = createReviewQueueStore(() => AT);
    const first = store.getState().load("sam");
    await store.getState().refresh("sam");
    answer.settle(LOADED);
    await first;
    expect(bridge.getGitHubReviewQueue).toHaveBeenCalledTimes(1);
  });

  it("keeps a loaded answer on screen while it is asked again and through a failure", async () => {
    const again = held<GitHubQueueResponse>();
    stubBridge({
      getGitHubReviewQueue: vi
        .fn()
        .mockResolvedValueOnce(LOADED)
        .mockReturnValueOnce(again.promise),
    });
    const store = createReviewQueueStore(() => AT);
    await store.getState().load("sam");
    const refreshing = store.getState().refresh("sam");
    expect(store.getState().entry?.queue.phase).toBe("loaded");
    again.settle({ ok: false, failure: { code: "network" } });
    await refreshing;
    expect(store.getState().entry).toEqual({
      login: "sam",
      queue: { phase: "loaded", value: QUEUE, fetchedAt: AT },
    });
  });

  it("keeps GitHub's refusal when there is no answer to keep", async () => {
    stubBridge({
      getGitHubReviewQueue: vi.fn().mockResolvedValue({ ok: false, failure: { code: "noToken" } }),
    });
    const store = createReviewQueueStore(() => AT);
    await store.getState().load("sam");
    expect(store.getState().entry).toEqual({
      login: "sam",
      queue: { phase: "failed", failure: { code: "noToken" } },
    });
  });

  it("settles on unexpected when the IPC call itself rejects", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    stubBridge({ getGitHubReviewQueue: vi.fn().mockRejectedValue(new Error("gone")) });
    const store = createReviewQueueStore(() => AT);
    await store.getState().load("sam");
    expect(store.getState().entry?.queue).toEqual({
      phase: "failed",
      failure: { code: "unexpected" },
    });
  });

  it("asks anew for another login, and drops the answer the old login's ask brings back", async () => {
    const old = held<GitHubQueueResponse>();
    const bridge = stubBridge({
      getGitHubReviewQueue: vi
        .fn()
        .mockReturnValueOnce(old.promise)
        .mockResolvedValueOnce({ ok: true, value: { items: [], total: 0 } }),
    });
    const store = createReviewQueueStore(() => AT);
    const asSam = store.getState().load("sam");
    await store.getState().load("lee");
    old.settle(LOADED);
    await asSam;
    expect(bridge.getGitHubReviewQueue).toHaveBeenCalledTimes(2);
    expect(store.getState().entry).toEqual({
      login: "lee",
      queue: { phase: "loaded", value: { items: [], total: 0 }, fetchedAt: AT },
    });
  });

  it("forgets the queue for a new sign-in, and keeps nothing an ask out at the time brings back", async () => {
    const out = held<GitHubQueueResponse>();
    stubBridge({ getGitHubReviewQueue: vi.fn().mockReturnValue(out.promise) });
    const store = createReviewQueueStore(() => AT);
    const asking = store.getState().load("sam");
    store.getState().forget();
    out.settle(LOADED);
    await asking;
    expect(store.getState().entry).toBeNull();
  });

  it("keeps what a row's action came to until it is pressed again, and forgets it for a new sign-in", () => {
    const store = createReviewQueueStore(() => AT);
    const copied = {
      kind: "prompt",
      prompt: "review it",
      onClipboard: true,
      historyNotice: null,
    } as const;
    store.getState().setOutcome("a", copied);
    store.getState().setOutcome("b", { kind: "failed", failure: { code: "noCheckout" } });
    store.getState().setOutcome("b", null);
    expect(store.getState().outcomes).toEqual({ a: copied });
    store.getState().forget();
    expect(store.getState().outcomes).toEqual({});
  });

  it("is a no-op with no bridge", async () => {
    vi.stubGlobal("window", {});
    const store = createReviewQueueStore(() => AT);
    await store.getState().load("sam");
    expect(store.getState().entry).toBeNull();
  });
});
