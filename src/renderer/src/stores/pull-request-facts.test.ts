import { afterEach, describe, expect, it, vi } from "vitest";
import type { GitHubPullRequestResponse } from "../../../shared/github-ipc";
import { githubPullRequestOf } from "../../../shared/pull-request";
import { stubBridge } from "./__fixtures__/bridge";
import { pullRequestInfo } from "./__fixtures__/github";
import { createPullRequestFactsStore, factsKey } from "./pull-request-facts";

// GitHub's facts about a pull request, kept by pull request: asked once per launch however many
// surfaces and tabs ask, asked again only on purpose, and settled whatever the bridge does.

const PR = githubPullRequestOf({ owner: "acme", repo: "widget" }, 482);
const LOADED: GitHubPullRequestResponse = { ok: true, value: pullRequestInfo() };
const AT = 1_700_000_000_000;

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the pull request facts store", () => {
  it("asks once per pull request, across spellings and concurrent asks", async () => {
    const bridge = stubBridge({ getGitHubPullRequest: vi.fn().mockResolvedValue(LOADED) });
    const store = createPullRequestFactsStore(() => AT);
    await Promise.all([store.getState().load(PR), store.getState().load({ ...PR, owner: "Acme" })]);
    await store.getState().load(PR);
    expect(bridge.getGitHubPullRequest).toHaveBeenCalledTimes(1);
    expect(bridge.getGitHubPullRequest).toHaveBeenCalledWith({ pullRequest: PR });
    expect(store.getState().facts[factsKey(PR)]).toEqual({
      pr: PR,
      info: { phase: "loaded", value: pullRequestInfo(), fetchedAt: AT },
    });
  });

  it("keeps GitHub's refusal, and asks again past main's memo when told to", async () => {
    const bridge = stubBridge({
      getGitHubPullRequest: vi
        .fn()
        .mockResolvedValueOnce({ ok: false, failure: { code: "notFound" } })
        .mockResolvedValue(LOADED),
    });
    const store = createPullRequestFactsStore(() => AT);
    await store.getState().load(PR);
    expect(store.getState().facts[factsKey(PR)]?.info).toEqual({
      phase: "failed",
      failure: { code: "notFound" },
    });
    await store.getState().refreshFailed();
    expect(bridge.getGitHubPullRequest).toHaveBeenLastCalledWith({ pullRequest: PR, fresh: true });
    expect(store.getState().facts[factsKey(PR)]?.info.phase).toBe("loaded");
    // Nothing failed now, so nothing is asked.
    await store.getState().refreshFailed();
    expect(bridge.getGitHubPullRequest).toHaveBeenCalledTimes(2);
  });

  it("settles a rejected IPC call as a failure, never an entry left loading", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    stubBridge({ getGitHubPullRequest: vi.fn().mockRejectedValue(new Error("IPC rejected")) });
    const store = createPullRequestFactsStore();
    await store.getState().load(PR);
    expect(store.getState().facts[factsKey(PR)]?.info).toEqual({
      phase: "failed",
      failure: { code: "unexpected" },
    });
  });
});
