import { afterEach, describe, expect, it, vi } from "vitest";
import type { GitHubQueue, GitHubQueueResponse } from "../../../shared/github-ipc";
import { githubPullRequestOf } from "../../../shared/pull-request";
import { stubBridge } from "./__fixtures__/bridge";
import {
  createReviewQueueStore,
  outcomesFor,
  queueFor,
  QUEUE_FRESH_MS,
  type RowOutcome,
} from "./review-queue";

// The review queue's store under the facts store's rules: asked when due and on Refresh, one ask
// at a time, a loaded answer kept through a refresh that fails, one login's queue and row outcomes
// never drawn for another, and no state in which it stands loading with nothing asked.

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
      outcomes: {},
    });
    clock = AT + QUEUE_FRESH_MS;
    await store.getState().load("sam");
    expect(bridge.getGitHubReviewQueue).toHaveBeenCalledTimes(2);
  });

  it("asks again, from main's memo, an answer older than main's background check, however young", async () => {
    const bridge = stubBridge({ getGitHubReviewQueue: vi.fn().mockResolvedValue(LOADED) });
    let clock = AT;
    const store = createReviewQueueStore(() => clock);
    await store.getState().load("sam");
    clock = AT + 10_000;
    await store.getState().load("sam", AT);
    expect(bridge.getGitHubReviewQueue).toHaveBeenCalledTimes(1);
    await store.getState().load("sam", AT + 5_000);
    expect(bridge.getGitHubReviewQueue).toHaveBeenCalledTimes(2);
    expect(bridge.getGitHubReviewQueue).toHaveBeenLastCalledWith({});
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
      outcomes: {},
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
      outcomes: {},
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
      outcomes: {},
    });
  });

  it("asks again for a login whose ask an ask for someone else replaced, never standing on loading", async () => {
    // sam's ask out, then lee's (gh signed in as lee), then sam again (signed back): every entry
    // in between is either an ask out or an answer, and the last one asked is drawn.
    const asks: Array<ReturnType<typeof held<GitHubQueueResponse>>> = [];
    const bridge = stubBridge({
      getGitHubReviewQueue: vi.fn(() => {
        const answer = held<GitHubQueueResponse>();
        asks.push(answer);
        return answer.promise;
      }),
    });
    const store = createReviewQueueStore(() => AT);
    const asSam = store.getState().load("sam");
    const asLee = store.getState().load("lee");
    expect(queueFor(store.getState().entry, "sam")).toBeNull();
    const asSamAgain = store.getState().load("sam");
    expect(bridge.getGitHubReviewQueue).toHaveBeenCalledTimes(3);
    for (const answer of asks) {
      answer.settle(LOADED);
    }
    await Promise.all([asSam, asLee, asSamAgain]);
    expect(queueFor(store.getState().entry, "sam")?.phase).toBe("loaded");
    // lee's answer was dropped with its entry, so lee asks afresh rather than reading "loading".
    void store.getState().load("lee");
    expect(bridge.getGitHubReviewQueue).toHaveBeenCalledTimes(4);
  });

  it("keeps what a row's action came to until it is pressed again, and draws it only for its login", async () => {
    const lees = held<GitHubQueueResponse>();
    stubBridge({
      getGitHubReviewQueue: vi
        .fn()
        .mockResolvedValueOnce(LOADED)
        .mockResolvedValueOnce(LOADED)
        .mockReturnValueOnce(lees.promise),
    });
    const store = createReviewQueueStore(() => AT);
    await store.getState().load("sam");
    const copied: RowOutcome = {
      kind: "prompt",
      prompt: "review it",
      onClipboard: true,
      historyNotice: null,
      command: { kind: "none" },
    };
    store.getState().setOutcome("sam", "a", copied);
    store.getState().setOutcome("sam", "b", { kind: "failed", failure: { code: "noCheckout" } });
    store.getState().setOutcome("sam", "b", null);
    expect(outcomesFor(store.getState().entry, "sam")).toEqual({ a: copied });
    // Kept through a refresh of the same login's queue.
    await store.getState().refresh("sam");
    expect(outcomesFor(store.getState().entry, "sam")).toEqual({ a: copied });

    // gh signed in as lee: nothing of sam's is drawn for lee, before lee's answer or after it,
    // and a press of sam's that settles late writes nothing for lee.
    expect(outcomesFor(store.getState().entry, "lee")).toEqual({});
    const asLee = store.getState().load("lee");
    store.getState().setOutcome("sam", "a", copied);
    lees.settle(LOADED);
    await asLee;
    expect(outcomesFor(store.getState().entry, "lee")).toEqual({});
    expect(queueFor(store.getState().entry, "sam")).toBeNull();
  });

  it("is a no-op with no bridge", async () => {
    vi.stubGlobal("window", {});
    const store = createReviewQueueStore(() => AT);
    await store.getState().load("sam");
    expect(store.getState().entry).toBeNull();
  });
});
