import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  GitHubPullRequestActivityResponse,
  GitHubPullRequestResponse,
} from "../../../shared/github-ipc";
import { githubPullRequestOf } from "../../../shared/pull-request";
import { stubBridge } from "./__fixtures__/bridge";
import { pullRequestActivity, pullRequestInfo } from "./__fixtures__/github";
import { compareKey, createPullRequestFactsStore, factsKey } from "./pull-request-facts";

// GitHub's facts about a pull request, kept by pull request: each part asked once per launch
// however many surfaces and tabs ask, one ask at a time, asked again only on purpose, a loaded
// answer kept through a refresh that fails, and settled whatever the bridge does.

const PR = githubPullRequestOf({ owner: "acme", repo: "widget" }, 482);
const LOADED: GitHubPullRequestResponse = { ok: true, value: pullRequestInfo() };
const ACTIVITY: GitHubPullRequestActivityResponse = { ok: true, value: pullRequestActivity() };
const AT = 1_700_000_000_000;
const REVIEWED = "a".repeat(40);
const HEAD = "b".repeat(40);
const NEWER = "c".repeat(40);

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
      activity: { phase: "idle" },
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

  it("asks once more, past main's memo, for a part that was out when a new credential came and failed", async () => {
    // The ask went out as the old reader; `refreshFailed` ran for the new one while it was out,
    // when it was neither failed nor answered. Its failure is the old reader's, not the new one's.
    let answer: (response: GitHubPullRequestResponse) => void = () => {};
    const bridge = stubBridge({
      getGitHubPullRequest: vi
        .fn()
        .mockImplementationOnce(
          () =>
            new Promise<GitHubPullRequestResponse>((resolve) => {
              answer = resolve;
            }),
        )
        .mockResolvedValue(LOADED),
    });
    const store = createPullRequestFactsStore(() => AT);
    const asked = store.getState().load(PR);
    await store.getState().refreshFailed();
    answer({ ok: false, failure: { code: "notFound" } });
    await asked;
    await vi.waitFor(() => {
      expect(store.getState().facts[factsKey(PR)]?.info.phase).toBe("loaded");
    });
    expect(bridge.getGitHubPullRequest).toHaveBeenCalledTimes(2);
    expect(bridge.getGitHubPullRequest).toHaveBeenLastCalledWith({ pullRequest: PR, fresh: true });
    // Once: a part that answered, failed or not, is not marked any more.
    await store.getState().load(PR);
    expect(bridge.getGitHubPullRequest).toHaveBeenCalledTimes(2);
  });

  it("keeps a loaded answer on screen while it asks again, and through a refresh that fails", async () => {
    let answer: (response: GitHubPullRequestResponse) => void = () => {};
    const bridge = stubBridge({
      getGitHubPullRequest: vi
        .fn()
        .mockResolvedValueOnce(LOADED)
        .mockImplementationOnce(
          () =>
            new Promise<GitHubPullRequestResponse>((resolve) => {
              answer = resolve;
            }),
        ),
    });
    let clock = AT;
    const store = createPullRequestFactsStore(() => clock);
    await store.getState().load(PR);
    clock = AT + 1000;
    const refreshing = store.getState().refresh(PR, null);
    // A second refresh while the first is out asks nothing more.
    await store.getState().refresh(PR, null);
    expect(bridge.getGitHubPullRequest).toHaveBeenCalledTimes(2);
    const loaded = { phase: "loaded", value: pullRequestInfo(), fetchedAt: AT };
    expect(store.getState().facts[factsKey(PR)]?.info).toEqual(loaded);
    answer({ ok: false, failure: { code: "network" } });
    await refreshing;
    expect(store.getState().facts[factsKey(PR)]?.info).toEqual(loaded);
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

  it("asks what is happening only when told to, once, beside the pull request's own answer", async () => {
    const bridge = stubBridge({
      getGitHubPullRequest: vi.fn().mockResolvedValue(LOADED),
      getGitHubPullRequestActivity: vi.fn().mockResolvedValue(ACTIVITY),
    });
    const store = createPullRequestFactsStore(() => AT);
    await store.getState().load(PR);
    expect(bridge.getGitHubPullRequestActivity).not.toHaveBeenCalled();
    await Promise.all([store.getState().loadActivity(PR), store.getState().loadActivity(PR)]);
    await store.getState().load(PR);
    expect(bridge.getGitHubPullRequestActivity).toHaveBeenCalledTimes(1);
    expect(bridge.getGitHubPullRequestActivity).toHaveBeenCalledWith({ pullRequest: PR });
    expect(bridge.getGitHubPullRequest).toHaveBeenCalledTimes(1);
    expect(store.getState().facts[factsKey(PR)]).toEqual({
      pr: PR,
      info: { phase: "loaded", value: pullRequestInfo(), fetchedAt: AT },
      activity: { phase: "loaded", value: pullRequestActivity(), fetchedAt: AT },
    });
  });

  it("asks the activity again after a refusal, and the pull request only if it failed too", async () => {
    const bridge = stubBridge({
      getGitHubPullRequest: vi.fn().mockResolvedValue(LOADED),
      getGitHubPullRequestActivity: vi
        .fn()
        .mockResolvedValueOnce({ ok: false, failure: { code: "noToken" } })
        .mockResolvedValue(ACTIVITY),
    });
    const store = createPullRequestFactsStore(() => AT);
    await store.getState().load(PR);
    await store.getState().loadActivity(PR);
    expect(store.getState().facts[factsKey(PR)]?.activity).toEqual({
      phase: "failed",
      failure: { code: "noToken" },
    });
    await store.getState().refreshFailed();
    expect(bridge.getGitHubPullRequestActivity).toHaveBeenLastCalledWith({
      pullRequest: PR,
      fresh: true,
    });
    expect(bridge.getGitHubPullRequest).toHaveBeenCalledTimes(1);
    expect(store.getState().facts[factsKey(PR)]?.activity.phase).toBe("loaded");
  });

  it("refreshes the activity with the pull request once it has been asked, and not before", async () => {
    const bridge = stubBridge({
      getGitHubPullRequest: vi.fn().mockResolvedValue(LOADED),
      getGitHubPullRequestActivity: vi.fn().mockResolvedValue(ACTIVITY),
    });
    const store = createPullRequestFactsStore(() => AT);
    await store.getState().refresh(PR, null);
    expect(bridge.getGitHubPullRequestActivity).not.toHaveBeenCalled();
    await store.getState().loadActivity(PR);
    await store.getState().refresh(PR, null);
    expect(bridge.getGitHubPullRequestActivity).toHaveBeenCalledTimes(2);
    expect(bridge.getGitHubPullRequestActivity).toHaveBeenLastCalledWith({
      pullRequest: PR,
      fresh: true,
    });
  });

  it("keeps a loaded activity on screen while it asks again, and through a refresh that fails", async () => {
    let answer: (response: GitHubPullRequestActivityResponse) => void = () => {};
    const bridge = stubBridge({
      getGitHubPullRequest: vi.fn().mockResolvedValue(LOADED),
      getGitHubPullRequestActivity: vi
        .fn()
        .mockResolvedValueOnce(ACTIVITY)
        .mockImplementationOnce(
          () =>
            new Promise<GitHubPullRequestActivityResponse>((resolve) => {
              answer = resolve;
            }),
        ),
    });
    let clock = AT;
    const store = createPullRequestFactsStore(() => clock);
    await store.getState().loadActivity(PR);
    clock = AT + 1000;
    const refreshing = store.getState().refresh(PR, null);
    // A second refresh while the first is out asks nothing more of either part.
    await store.getState().refresh(PR, null);
    expect(bridge.getGitHubPullRequestActivity).toHaveBeenCalledTimes(2);
    expect(bridge.getGitHubPullRequest).toHaveBeenCalledTimes(1);
    const loaded = { phase: "loaded", value: pullRequestActivity(), fetchedAt: AT };
    expect(store.getState().facts[factsKey(PR)]?.activity).toEqual(loaded);
    answer({ ok: false, failure: { code: "network" } });
    await refreshing;
    expect(store.getState().facts[factsKey(PR)]?.activity).toEqual(loaded);
  });

  it("settles a rejected activity call as a failure", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    stubBridge({
      getGitHubPullRequestActivity: vi.fn().mockRejectedValue(new Error("IPC rejected")),
    });
    const store = createPullRequestFactsStore();
    await store.getState().loadActivity(PR);
    expect(store.getState().facts[factsKey(PR)]?.activity).toEqual({
      phase: "failed",
      failure: { code: "unexpected" },
    });
  });
});

describe("the reader's Refresh", () => {
  it("asks every part again with what the other store keeps, shows it asking, once at a time", async () => {
    const bridge = stubBridge({
      getGitHubPullRequest: vi.fn().mockResolvedValue(LOADED),
      getGitHubPullRequestActivity: vi.fn().mockResolvedValue(ACTIVITY),
    });
    const store = createPullRequestFactsStore(() => AT);
    await store.getState().load(PR);
    await store.getState().loadActivity(PR);
    let finishAlongside: () => void = () => {};
    const alongside = vi.fn(
      () =>
        new Promise<null>((resolve) => {
          finishAlongside = () => resolve(null);
        }),
    );
    const pressed = store.getState().refreshByReader(PR, null, alongside);
    expect(store.getState().readerRefreshes[factsKey(PR)]).toEqual({ phase: "asking" });
    // A second press while the first is out asks nothing.
    await store.getState().refreshByReader(PR, null, alongside);
    expect(alongside).toHaveBeenCalledTimes(1);
    finishAlongside();
    await pressed;
    expect(bridge.getGitHubPullRequest).toHaveBeenLastCalledWith({ pullRequest: PR, fresh: true });
    expect(bridge.getGitHubPullRequestActivity).toHaveBeenLastCalledWith({
      pullRequest: PR,
      fresh: true,
    });
    expect(store.getState().readerRefreshes[factsKey(PR)]).toBeUndefined();
  });

  it("keeps the loaded answer and says why when GitHub could not be asked, until a press succeeds", async () => {
    stubBridge({
      getGitHubPullRequest: vi
        .fn()
        .mockResolvedValueOnce(LOADED)
        .mockResolvedValueOnce({ ok: false, failure: { code: "network" } })
        .mockResolvedValue(LOADED),
    });
    const store = createPullRequestFactsStore(() => AT);
    await store.getState().load(PR);
    await store.getState().refreshByReader(PR, null, () => Promise.resolve(null));
    expect(store.getState().readerRefreshes[factsKey(PR)]).toEqual({
      phase: "failed",
      failure: { code: "network" },
    });
    expect(store.getState().facts[factsKey(PR)]?.info.phase).toBe("loaded");
    await store.getState().refreshByReader(PR, null, () => Promise.resolve(null));
    expect(store.getState().readerRefreshes[factsKey(PR)]).toBeUndefined();
    // The other store's failure is the press's failure too.
    await store
      .getState()
      .refreshByReader(PR, null, () => Promise.resolve({ code: "timeout" } as const));
    expect(store.getState().readerRefreshes[factsKey(PR)]).toEqual({
      phase: "failed",
      failure: { code: "timeout" },
    });
  });
});

describe("the compares it keeps", () => {
  const AHEAD = { ok: true, value: { status: "ahead", aheadBy: 2, behindBy: 0 } } as const;

  it("asks once per pair of commits, and again for a new head", async () => {
    const bridge = stubBridge({ compareGitHubCommits: vi.fn().mockResolvedValue(AHEAD) });
    const store = createPullRequestFactsStore(() => AT);
    await Promise.all([
      store.getState().loadCompare(PR, REVIEWED, HEAD),
      store.getState().loadCompare({ ...PR, owner: "Acme" }, REVIEWED, HEAD),
    ]);
    expect(bridge.compareGitHubCommits).toHaveBeenCalledTimes(1);
    expect(bridge.compareGitHubCommits).toHaveBeenCalledWith({
      pullRequest: PR,
      base: REVIEWED,
      head: HEAD,
    });
    expect(store.getState().compares[compareKey(PR, REVIEWED, HEAD)]).toEqual({
      phase: "loaded",
      value: AHEAD.value,
      fetchedAt: AT,
    });
    await store.getState().loadCompare(PR, REVIEWED, NEWER);
    expect(bridge.compareGitHubCommits).toHaveBeenCalledTimes(2);
  });

  it("keeps a failed compare as failed, and does not ask that pair again", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const bridge = stubBridge({
      compareGitHubCommits: vi.fn().mockRejectedValue(new Error("IPC rejected")),
    });
    const store = createPullRequestFactsStore(() => AT);
    await store.getState().loadCompare(PR, REVIEWED, HEAD);
    await store.getState().loadCompare(PR, REVIEWED, HEAD);
    expect(bridge.compareGitHubCommits).toHaveBeenCalledTimes(1);
    expect(store.getState().compares[compareKey(PR, REVIEWED, HEAD)]).toEqual({
      phase: "failed",
      failure: { code: "unexpected" },
    });
  });

  it("asks a failed compare again with the other failed parts, and a loaded one never", async () => {
    const bridge = stubBridge({
      compareGitHubCommits: vi
        .fn()
        .mockResolvedValueOnce({ ok: false, failure: { code: "network" } })
        .mockResolvedValue(AHEAD),
    });
    const store = createPullRequestFactsStore(() => AT);
    await store.getState().loadCompare(PR, REVIEWED, HEAD);
    await store.getState().refreshFailed();
    expect(bridge.compareGitHubCommits).toHaveBeenCalledTimes(2);
    expect(bridge.compareGitHubCommits).toHaveBeenLastCalledWith({
      pullRequest: PR,
      base: REVIEWED,
      head: HEAD,
    });
    expect(store.getState().compares[compareKey(PR, REVIEWED, HEAD)]).toEqual({
      phase: "loaded",
      value: AHEAD.value,
      fetchedAt: AT,
    });
    // Nothing failed now, so nothing is asked.
    await store.getState().refreshFailed();
    expect(bridge.compareGitHubCommits).toHaveBeenCalledTimes(2);
  });

  it("asks the failed compare of the pair on screen again with a refresh, once at a time", async () => {
    let answer: (response: typeof AHEAD) => void = () => {};
    const bridge = stubBridge({
      getGitHubPullRequest: vi
        .fn()
        .mockResolvedValue({ ok: true, value: pullRequestInfo({ head: HEAD }) }),
      compareGitHubCommits: vi
        .fn()
        .mockResolvedValueOnce({ ok: false, failure: { code: "network" } })
        .mockImplementationOnce(
          () =>
            new Promise<typeof AHEAD>((resolve) => {
              answer = resolve;
            }),
        )
        .mockResolvedValue(AHEAD),
    });
    const store = createPullRequestFactsStore(() => AT);
    await store.getState().load(PR);
    await store.getState().loadCompare(PR, REVIEWED, HEAD);
    // Two refreshes at once ask the compare once between them.
    const refreshing = Promise.all([
      store.getState().refresh(PR, REVIEWED),
      store.getState().refresh(PR, REVIEWED),
    ]);
    await vi.waitFor(() => expect(bridge.compareGitHubCommits).toHaveBeenCalledTimes(2));
    answer(AHEAD);
    await refreshing;
    expect(bridge.compareGitHubCommits).toHaveBeenCalledTimes(2);
    expect(bridge.compareGitHubCommits).toHaveBeenLastCalledWith({
      pullRequest: PR,
      base: REVIEWED,
      head: HEAD,
    });
    expect(store.getState().compares[compareKey(PR, REVIEWED, HEAD)]).toEqual({
      phase: "loaded",
      value: AHEAD.value,
      fetchedAt: AT,
    });
    // A loaded pair never changes, so a refresh does not ask it again.
    await store.getState().refresh(PR, REVIEWED);
    expect(bridge.compareGitHubCommits).toHaveBeenCalledTimes(2);
  });

  it("leaves a failed compare of a pair no longer on screen to a new credential", async () => {
    const bridge = stubBridge({
      getGitHubPullRequest: vi
        .fn()
        .mockResolvedValue({ ok: true, value: pullRequestInfo({ head: NEWER }) }),
      compareGitHubCommits: vi.fn().mockResolvedValue({ ok: false, failure: { code: "network" } }),
    });
    const store = createPullRequestFactsStore(() => AT);
    await store.getState().loadCompare(PR, REVIEWED, HEAD);
    await store.getState().refresh(PR, REVIEWED);
    expect(bridge.compareGitHubCommits).toHaveBeenCalledTimes(1);
  });
});
