import { afterEach, describe, expect, it, vi } from "vitest";
import type { GitHubStatus } from "../../../shared/github-posting";
import { stubBridge } from "./__fixtures__/bridge";
import { githubStatus } from "./__fixtures__/github";
import { createGitHubStore } from "./github";

// The GitHub status store's one piece of logic beyond passing main's answer through: finding gh
// again when asked, without dropping an ask that arrives while a check runs.

const READY: GitHubStatus = githubStatus({ gh: { kind: "ready", login: "sam" } });

afterEach(() => {
  vi.unstubAllGlobals();
});

/** A promise and the function that settles it, for an answer the test hands over by hand. */
function deferred<Value>(): { promise: Promise<Value>; resolve: (value: Value) => void } {
  let resolve: (value: Value) => void = () => {};
  const promise = new Promise<Value>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

describe("checkGh", () => {
  it("answers whether gh went from not ready to ready, and keeps main's answer", async () => {
    stubBridge({ checkGitHubGh: vi.fn().mockResolvedValue(READY) });
    const store = createGitHubStore();
    expect(await store.getState().checkGh()).toBe(true);
    expect(store.getState().status).toEqual(READY);
    expect(await store.getState().checkGh()).toBe(false);
  });

  it("runs once more after a running check for every ask made meanwhile, not once each", async () => {
    const first = deferred<GitHubStatus>();
    const check = vi
      .fn()
      .mockReturnValueOnce(first.promise)
      .mockResolvedValueOnce(READY)
      .mockResolvedValue(githubStatus());
    stubBridge({ checkGitHubGh: check });
    const store = createGitHubStore();

    const running = store.getState().checkGh();
    const second = store.getState().checkGh();
    const third = store.getState().checkGh();
    expect(store.getState().checking).toBe(true);
    expect(check).toHaveBeenCalledTimes(1);

    first.resolve(githubStatus());
    expect(await running).toBe(false);
    expect(await second).toBe(true);
    expect(await third).toBe(true);
    expect(check).toHaveBeenCalledTimes(2);
    expect(store.getState()).toMatchObject({ status: READY, checking: false });
  });
});
