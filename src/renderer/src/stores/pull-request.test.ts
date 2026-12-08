import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { githubPullRequestOf } from "../../../shared/pull-request";
import type { GitHubInboxResponse, GitHubPullRequestResponse } from "../../../shared/github-ipc";
import type { PullRequestLocateResponse } from "../../../shared/pull-request-ipc";
import { HISTORY_NOT_WRITTEN, NO_HISTORY } from "../lib/prompt-history";
import { readPullRequestInput } from "../lib/pull-request-input";
import { promptFor } from "../lib/pull-request-prompt";
import { SHA_A, stubBridge } from "./__fixtures__/bridge";
import { pullRequestInfo } from "./__fixtures__/github";
import {
  INBOX_FRESH_MS,
  type DialogPrompt,
  initialBase,
  promptHistoryFor,
  refetchKey,
  suggestedBase,
  usePullRequestStore,
  validBase,
} from "./pull-request";

// Review Pull Request…'s state machine, without a window: the steps happen in order, each one
// answers into the state the dialog draws, and an answer for a pull request the reader has
// already moved on from is dropped rather than drawn under the wrong one.

const PR = githubPullRequestOf({ owner: "acme", repo: "widget" }, 12);

/** The dialog's first-review prompt from `text`, as the dialog builds it with no re-review due. */
function template(text: string): DialogPrompt {
  return (pr, prepared, history) => promptFor(text, pr, prepared, history);
}
const FOUND: PullRequestLocateResponse = {
  ok: true,
  value: {
    kind: "found",
    checkout: { repo: { path: "/code/widget", name: "widget" }, remote: "upstream" },
    base: { name: "main", from: "remoteHead" },
  },
};

const INITIAL = usePullRequestStore.getState();

/** The shape of the operation ids the store names its fetches and clones with. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

beforeEach(() => {
  usePullRequestStore.setState(INITIAL, true);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("readPullRequestInput", () => {
  it("reads an address and owner/repo#n, and refuses a bare number in the dialog", () => {
    expect(readPullRequestInput("   ")).toEqual({ kind: "empty" });
    expect(readPullRequestInput("https://github.com/acme/widget/pull/12/files")).toEqual({
      kind: "pullRequest",
      pullRequest: PR,
    });
    expect(readPullRequestInput("acme/widget#12")).toEqual({
      kind: "pullRequest",
      pullRequest: PR,
    });
    expect(readPullRequestInput("#12")).toEqual({ kind: "problem", problem: "number" });
    expect(readPullRequestInput("https://gitlab.com/a/b/pull/1")).toEqual({
      kind: "problem",
      problem: "notGitHub",
    });
    expect(readPullRequestInput("not a pr")).toEqual({ kind: "problem", problem: "unparseable" });
  });
});

describe("the base field", () => {
  it("starts from the suggestion, and accepts only a name git would", () => {
    expect(initialBase({ name: "develop", from: "localDefault" })).toBe("develop");
    expect(initialBase(null)).toBe("");
    expect(validBase(" main ")).toBe("main");
    expect(validBase("")).toBeNull();
    expect(validBase("-x")).toBeNull();
    expect(validBase("a b")).toBeNull();
    // Names BranchName admits and git refuses are field errors too, never a failed fetch.
    expect(validBase("a/.b")).toBeNull();
    expect(validBase("a.lock/b")).toBeNull();
  });
});

describe("suggestedBase", () => {
  const local = { name: "main", from: "remoteHead" } as const;
  const info = pullRequestInfo();

  it("takes GitHub's base over the checkout's guess, and the guess without it", () => {
    expect(suggestedBase(local, { phase: "loaded", info: { ...info, base: "release" } })).toEqual({
      name: "release",
      from: "api",
    });
    expect(suggestedBase(local, { phase: "loaded", info: { ...info, base: null } })).toBe(local);
    expect(suggestedBase(local, { phase: "failed", failure: { code: "notFound" } })).toBe(local);
    expect(suggestedBase(null, { phase: "loading" })).toBeNull();
  });
});

describe("usePullRequestStore", () => {
  it("finds a checkout and prefills the base from it", async () => {
    const bridge = stubBridge({ locatePullRequestCheckout: vi.fn().mockResolvedValue(FOUND) });
    await usePullRequestStore.getState().locate(PR);
    expect(bridge.locatePullRequestCheckout).toHaveBeenCalledWith({ pullRequest: PR });
    const state = usePullRequestStore.getState();
    expect(state.target).toBe(PR);
    expect(state.checkout).toMatchObject({ kind: "found", checkout: { remote: "upstream" } });
    expect(state.base).toBe("main");
    expect(state.busy).toBeNull();
  });

  it("offers Locate and the clone when no checkout is known, and keeps it on a dismissed picker", async () => {
    stubBridge();
    await usePullRequestStore.getState().locate(PR);
    expect(usePullRequestStore.getState().checkout).toEqual({ kind: "notFound" });
    await usePullRequestStore.getState().pickCheckout();
    expect(usePullRequestStore.getState().checkout).toEqual({ kind: "notFound" });
    expect(usePullRequestStore.getState().busy).toBeNull();
  });

  it("shows a refused location without losing the pull request", async () => {
    stubBridge({
      pickPullRequestCheckout: vi.fn().mockResolvedValue({
        ok: false,
        failure: { code: "noMatchingRemote", repo: "/code/other" },
      }),
    });
    await usePullRequestStore.getState().locate(PR);
    await usePullRequestStore.getState().pickCheckout();
    const state = usePullRequestStore.getState();
    expect(state.failure).toEqual({ code: "noMatchingRemote", repo: "/code/other" });
    expect(state.target).toBe(PR);
  });

  it("prepares with the checkout and base on screen, and answers the prompt", async () => {
    const bridge = stubBridge({ locatePullRequestCheckout: vi.fn().mockResolvedValue(FOUND) });
    await usePullRequestStore.getState().locate(PR);
    usePullRequestStore.getState().setBase("release");
    const prepared = await usePullRequestStore
      .getState()
      .prepare(template("review {pr} at {head}"));
    expect(bridge.preparePullRequest).toHaveBeenCalledWith({
      pullRequest: PR,
      checkout: { repoPath: "/code/widget", remote: "upstream" },
      base: "release",
      operation: expect.stringMatching(UUID),
    });
    expect(prepared?.prompt).toBe(`review https://github.com/acme/widget/pull/12 at ${SHA_A}`);
    expect(usePullRequestStore.getState().prepared).toEqual(prepared);
    // The list re-reads, so the new worktree is a row.
    expect(bridge.listPullRequestWorktrees).toHaveBeenCalled();
  });

  it("writes the pull request's history once the worktree is made and names it in the prompt", async () => {
    const bridge = stubBridge({ locatePullRequestCheckout: vi.fn().mockResolvedValue(FOUND) });
    await usePullRequestStore.getState().locate(PR);
    expect(bridge.writePullRequestHistory).not.toHaveBeenCalled();
    const prepared = await usePullRequestStore.getState().prepare(template("read {history}"));
    expect(bridge.writePullRequestHistory).toHaveBeenCalledTimes(1);
    expect(bridge.writePullRequestHistory).toHaveBeenCalledWith({ pullRequest: PR });
    expect(prepared).toEqual({
      result: expect.anything(),
      prompt: "read /userData/history/acme/widget-42.md",
      historyNotice: null,
    });
  });

  it("still answers the prompt when the history could not be written, saying so", async () => {
    stubBridge({
      locatePullRequestCheckout: vi.fn().mockResolvedValue(FOUND),
      writePullRequestHistory: vi.fn().mockResolvedValue({
        ok: false,
        failure: { code: "writeFailed" },
      }),
    });
    await usePullRequestStore.getState().locate(PR);
    const prepared = await usePullRequestStore.getState().prepare(template("read {history}"));
    expect(prepared?.prompt).toBe(`read ${NO_HISTORY}`);
    expect(prepared?.historyNotice).toBe(HISTORY_NOT_WRITTEN);
    expect(usePullRequestStore.getState().busy).toBeNull();
  });

  it("refuses to prepare without a valid base", async () => {
    const bridge = stubBridge({ locatePullRequestCheckout: vi.fn().mockResolvedValue(FOUND) });
    await usePullRequestStore.getState().locate(PR);
    usePullRequestStore.getState().setBase("not a branch");
    expect(await usePullRequestStore.getState().prepare(template("{pr}"))).toBeNull();
    expect(bridge.preparePullRequest).not.toHaveBeenCalled();
  });

  it("drops an answer for a pull request the reader has moved on from", async () => {
    let answer: (response: PullRequestLocateResponse) => void = () => {};
    stubBridge({
      locatePullRequestCheckout: vi
        .fn()
        .mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              answer = resolve;
            }),
        )
        .mockResolvedValue({ ok: true, value: { kind: "notFound" } }),
    });
    const first = usePullRequestStore.getState().locate(PR);
    // The reader pastes another while the first is still looking.
    usePullRequestStore.setState({ busy: null });
    const other = githubPullRequestOf({ owner: "acme", repo: "gadget" }, 3);
    await usePullRequestStore.getState().locate(other);
    answer(FOUND);
    await first;
    expect(usePullRequestStore.getState().target).toBe(other);
    expect(usePullRequestStore.getState().checkout).toEqual({ kind: "notFound" });
  });

  it("removes a worktree, says why one was refused, and re-reads the list either way", async () => {
    const bridge = stubBridge({
      removePullRequestWorktree: vi
        .fn()
        .mockResolvedValueOnce({ ok: false, failure: { code: "worktreeOpen", path: "/wt/a-1" } })
        .mockResolvedValue({ ok: true, value: { path: "/wt/a-1" } }),
    });
    const store = usePullRequestStore.getState();
    // Unconfirmed, nothing is removed: the first press only asks.
    await store.removeWorktree("/wt/a-1");
    expect(bridge.removePullRequestWorktree).not.toHaveBeenCalled();
    store.askRemove("/wt/a-1");
    expect(usePullRequestStore.getState().confirmingRemoval).toBe("/wt/a-1");
    store.cancelRemove();
    await store.removeWorktree("/wt/a-1");
    expect(bridge.removePullRequestWorktree).not.toHaveBeenCalled();

    store.askRemove("/wt/a-1");
    await store.removeWorktree("/wt/a-1");
    expect(usePullRequestStore.getState().removeFailure).toEqual({
      path: "/wt/a-1",
      failure: { code: "worktreeOpen", path: "/wt/a-1" },
    });
    expect(usePullRequestStore.getState().confirmingRemoval).toBeNull();
    store.askRemove("/wt/a-1");
    await store.removeWorktree("/wt/a-1");
    expect(usePullRequestStore.getState().removeFailure).toBeNull();
    expect(bridge.removePullRequestWorktree).toHaveBeenCalledTimes(2);
    expect(bridge.listPullRequestWorktrees).toHaveBeenCalledTimes(2);
  });

  it("cancels only an operation Cancel can stop, and a cancelled prepare says so quietly", async () => {
    const bridge = stubBridge({
      locatePullRequestCheckout: vi.fn().mockResolvedValue(FOUND),
      preparePullRequest: vi.fn().mockResolvedValue({ ok: false, failure: { code: "cancelled" } }),
    });
    await usePullRequestStore.getState().cancel();
    expect(bridge.cancelPullRequest).not.toHaveBeenCalled();
    await usePullRequestStore.getState().locate(PR);
    const preparing = usePullRequestStore.getState().prepare(template("{pr}"));
    expect(usePullRequestStore.getState().busy).toBe("preparing");
    await usePullRequestStore.getState().cancel();
    // The cancel names the operation the prepare was started under, and no other.
    const [prepareRequest] = vi.mocked(bridge.preparePullRequest).mock.calls[0] ?? [];
    expect(bridge.cancelPullRequest).toHaveBeenCalledTimes(1);
    expect(bridge.cancelPullRequest).toHaveBeenCalledWith({
      operation: prepareRequest?.operation,
    });
    expect(await preparing).toBeNull();
    expect(usePullRequestStore.getState()).toMatchObject({
      busy: null,
      failure: { code: "cancelled" },
    });
  });

  it("names the dialog's operation in a cancel, never the overview's fetch running beside it", async () => {
    let answerOverview: (value: unknown) => void = () => {};
    const bridge = stubBridge({
      locatePullRequestCheckout: vi.fn().mockResolvedValue(FOUND),
      preparePullRequest: vi
        .fn()
        .mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              answerOverview = resolve;
            }),
        )
        .mockResolvedValue({ ok: false, failure: { code: "cancelled" } }),
    });
    // The overview fetches acme/widget#12; the dialog then works on another pull request.
    const overview = usePullRequestStore.getState().fetchNewCommits(PR, "main");
    await vi.waitFor(() => expect(bridge.preparePullRequest).toHaveBeenCalledTimes(1));
    const other = githubPullRequestOf({ owner: "acme", repo: "gadget" }, 3);
    await usePullRequestStore.getState().locate(other);
    const preparing = usePullRequestStore.getState().prepare(template("{pr}"));
    await usePullRequestStore.getState().cancel();

    const calls = vi.mocked(bridge.preparePullRequest).mock.calls;
    const overviewOperation = calls[0]?.[0].operation;
    const dialogOperation = calls[1]?.[0].operation;
    expect(dialogOperation).toEqual(expect.stringMatching(UUID));
    expect(overviewOperation).not.toBe(dialogOperation);
    expect(bridge.cancelPullRequest).toHaveBeenCalledWith({ operation: dialogOperation });
    expect(await preparing).toBeNull();

    answerOverview({
      ok: true,
      value: {
        worktree: "/wt/acme/widget-12",
        head: SHA_A,
        base: "upstream/main",
        change: "moved",
      },
    });
    expect(await overview).toMatchObject({ kind: "fetched" });
    expect(bridge.cancelPullRequest).toHaveBeenCalledTimes(1);
  });

  it("starts nothing for the pull request the overview is fetching", async () => {
    const bridge = stubBridge({ locatePullRequestCheckout: vi.fn().mockResolvedValue(FOUND) });
    await usePullRequestStore.getState().locate(PR);
    usePullRequestStore.setState({ refetch: { phase: "fetching", about: refetchKey(PR) } });

    expect(await usePullRequestStore.getState().prepare(template("{pr}"))).toBeNull();
    await usePullRequestStore.getState().cloneCheckout();
    await usePullRequestStore.getState().locate(PR);
    expect(bridge.preparePullRequest).not.toHaveBeenCalled();
    expect(bridge.clonePullRequestRepo).not.toHaveBeenCalled();
    expect(bridge.locatePullRequestCheckout).toHaveBeenCalledTimes(1);
    expect(usePullRequestStore.getState().busy).toBeNull();

    // Another pull request is the dialog's to look up while that fetch runs.
    const other = githubPullRequestOf({ owner: "acme", repo: "gadget" }, 3);
    await usePullRequestStore.getState().locate(other);
    expect(bridge.locatePullRequestCheckout).toHaveBeenLastCalledWith({ pullRequest: other });
  });

  it("settles each dialog step on a failure when its IPC call rejects, so the next can run", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const unexpected = { code: "git", failure: { code: "unexpected" } };
    const rejected = vi.fn().mockRejectedValue(new Error("answer did not parse"));
    stubBridge({ locatePullRequestCheckout: rejected });
    await usePullRequestStore.getState().locate(PR);
    expect(usePullRequestStore.getState()).toMatchObject({ busy: null, failure: unexpected });

    stubBridge({
      locatePullRequestCheckout: vi
        .fn()
        .mockResolvedValue({ ok: true, value: { kind: "notFound" } }),
      clonePullRequestRepo: rejected,
    });
    await usePullRequestStore.getState().locate(PR);
    await usePullRequestStore.getState().cloneCheckout();
    expect(usePullRequestStore.getState()).toMatchObject({ busy: null, failure: unexpected });

    const bridge = stubBridge({
      locatePullRequestCheckout: vi.fn().mockResolvedValue(FOUND),
      preparePullRequest: rejected,
    });
    await usePullRequestStore.getState().locate(PR);
    expect(await usePullRequestStore.getState().prepare(template("{pr}"))).toBeNull();
    expect(usePullRequestStore.getState()).toMatchObject({ busy: null, failure: unexpected });
    // Nothing is left for a Cancel to name.
    await usePullRequestStore.getState().cancel();
    expect(bridge.cancelPullRequest).not.toHaveBeenCalled();
  });

  it("keeps an operation running, and visible, across closing the dialog", async () => {
    let answer: (value: unknown) => void = () => {};
    stubBridge({
      locatePullRequestCheckout: vi.fn().mockResolvedValue(FOUND),
      preparePullRequest: vi.fn().mockImplementation(
        () =>
          new Promise((resolve) => {
            answer = resolve;
          }),
      ),
    });
    usePullRequestStore.getState().openDialog();
    await usePullRequestStore.getState().locate(PR);
    const preparing = usePullRequestStore.getState().prepare(template("{pr}"));
    usePullRequestStore.getState().close();
    usePullRequestStore.getState().openDialog();
    expect(usePullRequestStore.getState().busy).toBe("preparing");
    answer({
      ok: true,
      value: {
        worktree: "/wt/acme/widget-12",
        head: SHA_A,
        base: "origin/main",
        change: "created",
      },
    });
    expect((await preparing)?.prompt).toBe("https://github.com/acme/widget/pull/12");
  });

  it("prefills GitHub's base whichever answer lands first, and asks about the pull request once", async () => {
    const github: GitHubPullRequestResponse = {
      ok: true,
      value: pullRequestInfo({ title: "Fix it", draft: true, base: "release" }),
    };
    let answerGitHub: (response: GitHubPullRequestResponse) => void = () => {};
    const bridge = stubBridge({
      locatePullRequestCheckout: vi.fn().mockResolvedValue(FOUND),
      getGitHubPullRequest: vi.fn().mockImplementation(
        () =>
          new Promise((resolve) => {
            answerGitHub = resolve;
          }),
      ),
    });
    // The checkout first: the local guess stands until GitHub answers…
    await usePullRequestStore.getState().locate(PR);
    expect(usePullRequestStore.getState().base).toBe("main");
    expect(usePullRequestStore.getState().info).toEqual({ phase: "loading" });
    answerGitHub(github);
    await vi.waitFor(() => expect(usePullRequestStore.getState().base).toBe("release"));
    expect(usePullRequestStore.getState().info).toEqual({ phase: "loaded", info: github.value });
    expect(bridge.getGitHubPullRequest).toHaveBeenCalledWith({ pullRequest: PR });

    // …and GitHub first: the checkout lands on GitHub's base directly.
    usePullRequestStore.setState(INITIAL, true);
    stubBridge({
      locatePullRequestCheckout: vi.fn().mockImplementation(async () => {
        await new Promise((resolve) => {
          setTimeout(resolve, 5);
        });
        return FOUND;
      }),
      getGitHubPullRequest: vi.fn().mockResolvedValue(github),
    });
    await usePullRequestStore.getState().locate(PR);
    expect(usePullRequestStore.getState().base).toBe("release");
  });

  it("never overwrites a base the reader typed, and keeps the local guess when GitHub cannot say", async () => {
    let answerGitHub: (response: GitHubPullRequestResponse) => void = () => {};
    stubBridge({
      locatePullRequestCheckout: vi.fn().mockResolvedValue(FOUND),
      getGitHubPullRequest: vi.fn().mockImplementation(
        () =>
          new Promise((resolve) => {
            answerGitHub = resolve;
          }),
      ),
    });
    await usePullRequestStore.getState().locate(PR);
    usePullRequestStore.getState().setBase("develop");
    answerGitHub({
      ok: true,
      value: pullRequestInfo({ state: "merged", base: "release" }),
    });
    await vi.waitFor(() => expect(usePullRequestStore.getState().info.phase).toBe("loaded"));
    expect(usePullRequestStore.getState().base).toBe("develop");

    usePullRequestStore.setState(INITIAL, true);
    stubBridge({ locatePullRequestCheckout: vi.fn().mockResolvedValue(FOUND) });
    await usePullRequestStore.getState().locate(PR);
    await vi.waitFor(() => expect(usePullRequestStore.getState().info.phase).toBe("failed"));
    expect(usePullRequestStore.getState().base).toBe("main");
  });
});

describe("the overview's Fetch new commits", () => {
  const PREPARED = {
    ok: true,
    value: { worktree: "/wt/acme/widget-12", head: SHA_A, base: "upstream/main", change: "moved" },
  } as const;

  it("locates the remembered checkout, fetches through the flow, and re-reads the worktrees", async () => {
    const bridge = stubBridge({
      locatePullRequestCheckout: vi.fn().mockResolvedValue(FOUND),
      preparePullRequest: vi.fn().mockResolvedValue(PREPARED),
    });
    const fetching = usePullRequestStore.getState().fetchNewCommits(PR, "main");
    expect(usePullRequestStore.getState().refetch).toEqual({
      phase: "fetching",
      about: refetchKey(PR),
    });
    expect(await fetching).toEqual({ kind: "fetched", prepared: PREPARED.value });
    expect(bridge.preparePullRequest).toHaveBeenCalledWith({
      pullRequest: PR,
      checkout: { repoPath: "/code/widget", remote: "upstream" },
      base: "main",
      operation: expect.stringMatching(UUID),
    });
    expect(bridge.listPullRequestWorktrees).toHaveBeenCalledTimes(1);
    expect(usePullRequestStore.getState().refetch).toBeNull();
    // The dialog's own state is not the overview's.
    expect(usePullRequestStore.getState().busy).toBeNull();
    expect(usePullRequestStore.getState().target).toBeNull();
  });

  it("keeps the flow's refusal, and still re-reads the worktrees it may have moved", async () => {
    const refusal = { code: "worktreeDirty", path: "/wt/acme/widget-12", reason: "uncommitted" };
    const bridge = stubBridge({
      locatePullRequestCheckout: vi.fn().mockResolvedValue(FOUND),
      preparePullRequest: vi.fn().mockResolvedValue({ ok: false, failure: refusal }),
    });
    expect(await usePullRequestStore.getState().fetchNewCommits(PR, "main")).toEqual({
      kind: "failed",
      failure: { code: "flow", failure: refusal },
    });
    expect(usePullRequestStore.getState().refetch).toEqual({
      phase: "failed",
      about: refetchKey(PR),
      failure: { code: "flow", failure: refusal },
    });
    expect(bridge.listPullRequestWorktrees).toHaveBeenCalledTimes(1);
  });

  it("fetches nothing when main remembers no checkout, and never opens a picker", async () => {
    const bridge = stubBridge({
      locatePullRequestCheckout: vi
        .fn()
        .mockResolvedValue({ ok: true, value: { kind: "notFound" } }),
    });
    expect(await usePullRequestStore.getState().fetchNewCommits(PR, "main")).toEqual({
      kind: "failed",
      failure: { code: "noCheckout" },
    });
    expect(usePullRequestStore.getState().refetch).toMatchObject({
      failure: { code: "noCheckout" },
    });
    expect(bridge.preparePullRequest).not.toHaveBeenCalled();
    expect(bridge.pickPullRequestCheckout).not.toHaveBeenCalled();
  });

  it("settles as unexpected when an IPC call rejects, so the next fetch can run", async () => {
    stubBridge({
      locatePullRequestCheckout: vi.fn().mockRejectedValue(new Error("answer did not parse")),
    });
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await usePullRequestStore.getState().fetchNewCommits(PR, "main")).toEqual({
      kind: "failed",
      failure: { code: "unexpected" },
    });
    expect(usePullRequestStore.getState().refetch).toEqual({
      phase: "failed",
      about: refetchKey(PR),
      failure: { code: "unexpected" },
    });

    const bridge = stubBridge({
      locatePullRequestCheckout: vi.fn().mockResolvedValue(FOUND),
      preparePullRequest: vi.fn().mockResolvedValue(PREPARED),
    });
    expect(await usePullRequestStore.getState().fetchNewCommits(PR, "main")).toEqual({
      kind: "fetched",
      prepared: PREPARED.value,
    });
    expect(bridge.preparePullRequest).toHaveBeenCalledTimes(1);
  });

  it("stands down while the dialog runs an operation of its own", async () => {
    const bridge = stubBridge({ locatePullRequestCheckout: vi.fn().mockResolvedValue(FOUND) });
    usePullRequestStore.setState({ busy: "preparing" });
    expect(await usePullRequestStore.getState().fetchNewCommits(PR, "main")).toEqual({
      kind: "waits",
    });
    expect(bridge.locatePullRequestCheckout).not.toHaveBeenCalled();
    expect(usePullRequestStore.getState().refetch).toBeNull();
  });
});

describe("the inbox", () => {
  const INBOX: GitHubInboxResponse = {
    ok: true,
    value: {
      items: [
        {
          pullRequest: PR,
          title: "Fix it",
          author: "someone",
          updatedAt: "2026-10-01T00:00:00Z",
          draft: false,
        },
      ],
      total: 1,
      incomplete: false,
    },
  };

  afterEach(() => {
    vi.useRealTimers();
  });

  it("asks for the login's review requests, and not again while the list is fresh", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const bridge = stubBridge({ listReviewRequests: vi.fn().mockResolvedValue(INBOX) });
    const { refreshInbox } = usePullRequestStore.getState();
    await refreshInbox("octocat");
    expect(bridge.listReviewRequests).toHaveBeenCalledWith({ login: "octocat" });
    expect(usePullRequestStore.getState().inbox).toMatchObject({
      phase: "loaded",
      who: "octocat",
      rows: INBOX.value,
    });
    await refreshInbox("octocat");
    expect(bridge.listReviewRequests).toHaveBeenCalledTimes(1);
    // Refresh always asks; so does a reopening once the list has aged.
    await refreshInbox("octocat", { force: true });
    expect(bridge.listReviewRequests).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(INBOX_FRESH_MS);
    await refreshInbox("octocat");
    expect(bridge.listReviewRequests).toHaveBeenCalledTimes(3);
    // Another login is another list.
    await refreshInbox("hubot");
    expect(bridge.listReviewRequests).toHaveBeenLastCalledWith({ login: "hubot" });
  });

  it("keeps the last list on screen under a failed refresh", async () => {
    stubBridge({
      listReviewRequests: vi
        .fn()
        .mockResolvedValueOnce(INBOX)
        .mockResolvedValue({
          ok: false,
          failure: { code: "rateLimited", resetAt: 1, scope: "anonymous" },
        }),
    });
    await usePullRequestStore.getState().refreshInbox("octocat");
    await usePullRequestStore.getState().refreshInbox("octocat", { force: true });
    expect(usePullRequestStore.getState().inbox).toEqual({
      phase: "failed",
      who: "octocat",
      rows: INBOX.value,
      failure: { code: "rateLimited", resetAt: 1, scope: "anonymous" },
    });
  });

  it("drops an answer for a login the reader has since changed", async () => {
    let answer: (response: GitHubInboxResponse) => void = () => {};
    stubBridge({
      listReviewRequests: vi
        .fn()
        .mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              answer = resolve;
            }),
        )
        .mockResolvedValue({ ok: true, value: { items: [], total: 0, incomplete: false } }),
    });
    const first = usePullRequestStore.getState().refreshInbox("octocat");
    await usePullRequestStore.getState().refreshInbox("hubot");
    answer(INBOX);
    await first;
    expect(usePullRequestStore.getState().inbox).toMatchObject({ phase: "loaded", who: "hubot" });
  });

  it("settles a rejected IPC call as a failure, never a list left loading", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    stubBridge({ listReviewRequests: vi.fn().mockRejectedValue(new Error("IPC rejected")) });
    await usePullRequestStore.getState().refreshInbox("octocat");
    expect(usePullRequestStore.getState().inbox).toEqual({
      phase: "failed",
      who: "octocat",
      rows: null,
      failure: { code: "unexpected" },
    });
  });
});

describe("GitHub's account of the pull request", () => {
  it("settles a rejected IPC call as a failure, and the local base stands", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    stubBridge({
      locatePullRequestCheckout: vi.fn().mockResolvedValue(FOUND),
      getGitHubPullRequest: vi.fn().mockRejectedValue(new Error("IPC rejected")),
    });
    await usePullRequestStore.getState().locate(PR);
    await vi.waitFor(() =>
      expect(usePullRequestStore.getState().info).toEqual({
        phase: "failed",
        failure: { code: "unexpected" },
      }),
    );
    expect(usePullRequestStore.getState().base).toBe("main");
  });
});

describe("promptHistoryFor", () => {
  it("answers the written file's path", async () => {
    const bridge = stubBridge();
    expect(await promptHistoryFor(PR)).toEqual({
      value: "/userData/history/acme/widget-42.md",
      notice: null,
    });
    expect(bridge.writePullRequestHistory).toHaveBeenCalledWith({ pullRequest: PR });
  });

  it("reads a call that rejected as a history not written, never as a throw", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    stubBridge({ writePullRequestHistory: vi.fn().mockRejectedValue(new Error("gone")) });
    expect(await promptHistoryFor(PR)).toEqual({
      value: NO_HISTORY,
      notice: HISTORY_NOT_WRITTEN,
    });
  });
});
