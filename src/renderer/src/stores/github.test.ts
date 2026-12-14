import { afterEach, describe, expect, it, vi } from "vitest";
import type { GitHubStatus } from "../../../shared/github-posting";
import { stubBridge } from "./__fixtures__/bridge";
import { connectedAs, NOT_INSTALLED } from "./__fixtures__/github";
import { createGitHubStore } from "./github";

// The GitHub status store's logic beyond passing main's answer through: answering, for every ask,
// whether gh is now signed in as someone it was not; and keeping only the latest ask's answer.

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("load", () => {
  it("answers whether gh is signed in as someone it was not, logins compared without case", async () => {
    const get = vi
      .fn()
      .mockResolvedValueOnce(connectedAs("sam"))
      .mockResolvedValueOnce(connectedAs("SAM"))
      .mockResolvedValueOnce(connectedAs("mira"))
      .mockResolvedValue(NOT_INSTALLED);
    stubBridge({ getGitHubStatus: get });
    const store = createGitHubStore();
    expect(await store.getState().load()).toBe(true);
    expect(await store.getState().load()).toBe(false);
    expect(await store.getState().load()).toBe(true);
    expect(await store.getState().load()).toBe(false);
    expect(store.getState().status).toEqual(NOT_INSTALLED);
  });

  it("drops an answer a later ask overtook", async () => {
    let settleFirst: (status: GitHubStatus) => void = () => {};
    const get = vi
      .fn()
      .mockReturnValueOnce(
        new Promise<GitHubStatus>((settle) => {
          settleFirst = settle;
        }),
      )
      .mockResolvedValue(connectedAs("sam"));
    stubBridge({ getGitHubStatus: get });
    const store = createGitHubStore();
    const first = store.getState().load();
    expect(await store.getState().load()).toBe(true);
    settleFirst(NOT_INSTALLED);
    expect(await first).toBe(false);
    expect(store.getState().status).toEqual(connectedAs("sam"));
  });
});
