import { afterEach, describe, expect, it, vi } from "vitest";
import type { GitHubStatus } from "../../../shared/github-posting";
import { stubBridge } from "./__fixtures__/bridge";
import { githubStatus } from "./__fixtures__/github";
import { createGitHubStore } from "./github";

// The GitHub status store's logic beyond passing main's answer through: finding gh again when
// asked, without dropping an ask that arrives while a check runs; answering, for every ask, whether
// gh is now signed in as someone it was not; and keeping only the latest ask's answer.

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

  it("answers true when gh is signed in as another login than before", async () => {
    const OTHER = githubStatus({ gh: { kind: "ready", login: "mira" } });
    stubBridge({ checkGitHubGh: vi.fn().mockResolvedValueOnce(READY).mockResolvedValue(OTHER) });
    const store = createGitHubStore();
    await store.getState().checkGh();
    expect(await store.getState().checkGh()).toBe(true);
  });
});

describe("load", () => {
  it("answers whether gh is signed in as someone it was not, logins compared without case", async () => {
    const get = vi
      .fn()
      .mockResolvedValueOnce(READY)
      .mockResolvedValueOnce(githubStatus({ gh: { kind: "ready", login: "SAM" } }))
      .mockResolvedValueOnce(githubStatus({ gh: { kind: "ready", login: "mira" } }))
      .mockResolvedValue(githubStatus());
    stubBridge({ getGitHubStatus: get });
    const store = createGitHubStore();
    expect(await store.getState().load()).toBe(true);
    expect(await store.getState().load()).toBe(false);
    expect(await store.getState().load()).toBe(true);
    expect(await store.getState().load()).toBe(false);
    expect(store.getState().status).toEqual(githubStatus());
  });
});

describe("chooseGh", () => {
  it("answers main's refusal, and whether the choice signed gh in", async () => {
    stubBridge({
      chooseGitHubGh: vi
        .fn()
        .mockResolvedValueOnce({ ok: false, refused: "insideApp", status: githubStatus() })
        .mockResolvedValue({ ok: true, status: READY }),
    });
    const store = createGitHubStore();
    expect(await store.getState().chooseGh()).toEqual({
      refused: "insideApp",
      signedInAnew: false,
    });
    expect(await store.getState().chooseGh()).toEqual({ refused: null, signedInAnew: true });
    expect(store.getState().status).toEqual(READY);
  });

  it("is not undone by a check that started before it and answers after", async () => {
    // Main answers a detection the choice replaced with what that one found: the old gh.
    const stale = deferred<GitHubStatus>();
    stubBridge({
      checkGitHubGh: vi.fn().mockReturnValue(stale.promise),
      chooseGitHubGh: vi.fn().mockResolvedValue({ ok: true, status: READY }),
    });
    const store = createGitHubStore();
    const checking = store.getState().checkGh();
    expect((await store.getState().chooseGh()).signedInAnew).toBe(true);
    stale.resolve(githubStatus());
    expect(await checking).toBe(false);
    expect(store.getState()).toMatchObject({ status: READY, checking: false });
  });
});
