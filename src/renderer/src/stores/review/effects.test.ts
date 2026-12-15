import type { PullRequest } from "../../../../shared/pull-request";
import { describe, expect, it, vi } from "vitest";
import type { Session } from "../../../../shared/session";
import { makeBridge, SHA_A, SHA_B } from "../__fixtures__/bridge";
import {
  ID_A,
  ID_B,
  store,
  slice,
  refsReviewSession,
  hydrateWith,
  freshStorePerTest,
} from "../__fixtures__/review-store";

freshStorePerTest();

describe("the pull request's fetched head", () => {
  const PR = { host: "github.com", owner: "acme", repo: "widget", number: 12 } as const;

  function prReviewSession(id: string, repoPath: string): Session {
    const session = refsReviewSession(id, repoPath, "origin/main", SHA_A);
    return {
      ...session,
      reviewOrigin:
        session.reviewOrigin === null
          ? null
          : { ...session.reviewOrigin, reviewedHead: SHA_A, pr: PR },
    };
  }

  it("is read from the review's repository when it derives, and only for a review of a PR", async () => {
    const bridge = makeBridge({
      getPullRequestHead: vi.fn().mockResolvedValue({ ok: true, value: SHA_B }),
    });
    await hydrateWith(bridge, {
      sessions: [
        prReviewSession(ID_A, "/wt/acme/widget-12"),
        refsReviewSession(ID_B, "/repo-b", "main", SHA_A),
      ],
      activeSessionId: ID_A,
    });
    await vi.waitFor(() => {
      expect(slice(ID_A).prHead).toBe(SHA_B);
    });
    expect(bridge.getPullRequestHead).toHaveBeenCalledWith({
      repoPath: "/wt/acme/widget-12",
      pullRequest: PR,
    });

    store.getState().activateSession(ID_B);
    await vi.waitFor(() => {
      expect(slice(ID_B).diff.phase).toBe("loaded");
    });
    expect(bridge.getPullRequestHead).toHaveBeenCalledTimes(1);
    expect(slice(ID_B).prHead).toBeNull();
  });

  it("is re-read for every derived review of a PR after a fetch, and not for the rest", async () => {
    const getPullRequestHead = vi.fn().mockResolvedValue({ ok: true, value: null });
    const bridge = makeBridge({ getPullRequestHead });
    await hydrateWith(bridge, {
      sessions: [
        prReviewSession(ID_A, "/wt/acme/widget-12"),
        prReviewSession(ID_B, "/code/widget"),
      ],
      activeSessionId: ID_A,
    });
    await vi.waitFor(() => {
      expect(slice(ID_A).diff.phase).toBe("loaded");
    });
    expect(slice(ID_A).prHead).toBeNull();

    getPullRequestHead.mockResolvedValue({ ok: true, value: SHA_B });
    await store.getState().refreshPullRequestHeads(PR);
    expect(slice(ID_A).prHead).toBe(SHA_B);
    expect(getPullRequestHead).not.toHaveBeenCalledWith({
      repoPath: "/code/widget",
      pullRequest: PR,
    });
    expect(slice(ID_B).prHead).toBeNull();
  });

  it("reads a failed answer as no fetched head", async () => {
    const bridge = makeBridge({
      getPullRequestHead: vi.fn().mockResolvedValue({ ok: false, failure: { code: "timeout" } }),
    });
    await hydrateWith(bridge, {
      sessions: [prReviewSession(ID_A, "/wt/acme/widget-12")],
      activeSessionId: ID_A,
    });
    await vi.waitFor(() => {
      expect(slice(ID_A).diff.phase).toBe("loaded");
    });
    expect(slice(ID_A).prHead).toBeNull();
  });
});

describe("the check against GitHub's diff", () => {
  const PR = { host: "github.com", owner: "acme", repo: "widget", number: 12 } as const;
  const POSTABLE = {
    id: "00000000-0000-4000-8000-000000000001",
    file: "a.ts",
    side: "additions",
    startLine: 1,
    endLine: 2,
    body: "For the reader.",
    postable: "For the author.",
  } as const;
  const COMPARED = {
    ok: true,
    value: { kind: "compared", head: SHA_A, outside: [POSTABLE.id] },
  } as const;

  function prReview(
    id: string,
    comments: Session["comments"],
    reviewedHead: string | null = SHA_A,
    pr: PullRequest = PR,
  ): Session {
    const session = refsReviewSession(id, `/repo-${id.slice(0, 4)}`, "origin/main", SHA_A);
    return {
      ...session,
      comments,
      reviewOrigin:
        session.reviewOrigin === null ? null : { ...session.reviewOrigin, reviewedHead, pr },
    };
  }

  function heldCheck() {
    let answer: (response: unknown) => void = () => {};
    const checkGitHubDiff = vi.fn().mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    );
    return { checkGitHubDiff, answer: (response: unknown) => answer(response) };
  }

  it("asks once when a review of a PR derives, with every comment's anchor, and keeps the answer", async () => {
    const checkGitHubDiff = vi.fn().mockResolvedValue(COMPARED);
    await hydrateWith(makeBridge({ checkGitHubDiff }), {
      sessions: [prReview(ID_A, [POSTABLE])],
      activeSessionId: ID_A,
    });
    await vi.waitFor(() => {
      expect(slice(ID_A).githubCheck).toEqual({
        status: "checked",
        check: COMPARED.value,
        staleBecause: null,
      });
    });
    expect(checkGitHubDiff).toHaveBeenCalledWith({
      pullRequest: PR,
      reviewedHead: SHA_A,
      anchors: [{ id: POSTABLE.id, file: "a.ts", side: "additions", startLine: 1, endLine: 2 }],
    });
    await store.getState().refreshPullRequestHeads({ ...PR, owner: "ACME", repo: "Widget" });
    expect(checkGitHubDiff).toHaveBeenCalledTimes(2);
    expect(checkGitHubDiff).toHaveBeenLastCalledWith(expect.objectContaining({ fresh: true }));
    expect(checkGitHubDiff.mock.calls[0]?.[0]).not.toHaveProperty("fresh");
  });

  it("re-checks only the reviews of the pull request that was fetched", async () => {
    const checkGitHubDiff = vi.fn().mockResolvedValue(COMPARED);
    const getPullRequestHead = vi.fn().mockResolvedValue({ ok: true, value: null });
    const other = { ...PR, number: 13 };
    await hydrateWith(makeBridge({ checkGitHubDiff, getPullRequestHead }), {
      sessions: [prReview(ID_A, [POSTABLE]), prReview(ID_B, [POSTABLE], SHA_A, other)],
      activeSessionId: ID_A,
    });
    store.getState().activateSession(ID_B);
    await vi.waitFor(() => {
      expect(slice(ID_B).githubCheck?.status).toBe("checked");
    });
    expect(checkGitHubDiff).toHaveBeenCalledTimes(2);
    getPullRequestHead.mockClear();

    await store.getState().refreshPullRequestHeads(other);
    expect(checkGitHubDiff).toHaveBeenCalledTimes(3);
    expect(checkGitHubDiff).toHaveBeenLastCalledWith(
      expect.objectContaining({ pullRequest: other }),
    );
    expect(getPullRequestHead).toHaveBeenCalledTimes(1);
    expect(getPullRequestHead).toHaveBeenCalledWith(
      expect.objectContaining({ pullRequest: other }),
    );
  });

  it("never asks for a review with nothing written for the author, or no reviewed commit", async () => {
    const checkGitHubDiff = vi.fn();
    const { postable: _unused, ...forTheReader } = POSTABLE;
    await hydrateWith(makeBridge({ checkGitHubDiff }), {
      sessions: [prReview(ID_A, [forTheReader]), prReview(ID_B, [POSTABLE], null)],
      activeSessionId: ID_A,
    });
    await vi.waitFor(() => {
      expect(slice(ID_A).diff.phase).toBe("loaded");
    });
    store.getState().activateSession(ID_B);
    await vi.waitFor(() => {
      expect(slice(ID_B).diff.phase).toBe("loaded");
    });
    expect(checkGitHubDiff).not.toHaveBeenCalled();
    expect(slice(ID_A).githubCheck).toBeNull();
  });

  it("keeps GitHub's failure as unchecked, trusting the local diff", async () => {
    await hydrateWith(makeBridge(), {
      sessions: [prReview(ID_A, [POSTABLE])],
      activeSessionId: ID_A,
    });
    await vi.waitFor(() => {
      expect(slice(ID_A).githubCheck).toEqual({
        status: "unchecked",
        failure: { code: "network" },
      });
    });
    expect(slice(ID_A).diff.phase).toBe("loaded");
  });

  it("keeps the last answer, marked stale, when a re-check fails", async () => {
    const limited = { code: "rateLimited", resetAt: 1, scope: "anonymous" } as const;
    const checkGitHubDiff = vi
      .fn()
      .mockResolvedValueOnce(COMPARED)
      .mockResolvedValue({ ok: false, failure: limited });
    await hydrateWith(makeBridge({ checkGitHubDiff }), {
      sessions: [prReview(ID_A, [POSTABLE])],
      activeSessionId: ID_A,
    });
    await vi.waitFor(() => {
      expect(slice(ID_A).githubCheck?.status).toBe("checked");
    });
    await store.getState().refreshPullRequestHeads(PR);
    expect(slice(ID_A).githubCheck).toEqual({
      status: "checked",
      check: COMPARED.value,
      staleBecause: limited,
    });
  });

  it("settles a rejected IPC call as unchecked rather than leaving it hanging", async () => {
    const checkGitHubDiff = vi.fn().mockRejectedValue(new Error("IPC rejected"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    await hydrateWith(makeBridge({ checkGitHubDiff }), {
      sessions: [prReview(ID_A, [POSTABLE])],
      activeSessionId: ID_A,
    });
    await vi.waitFor(() => {
      expect(slice(ID_A).githubCheck).toEqual({
        status: "unchecked",
        failure: { code: "unexpected" },
      });
    });
  });

  it("drops an answer that lands after its tab closed", async () => {
    const held = heldCheck();
    await hydrateWith(makeBridge({ checkGitHubDiff: held.checkGitHubDiff }), {
      sessions: [prReview(ID_A, [POSTABLE])],
      activeSessionId: ID_A,
    });
    await vi.waitFor(() => {
      expect(held.checkGitHubDiff).toHaveBeenCalled();
    });
    store.getState().closeSession(ID_A);
    held.answer(COMPARED);
    await Promise.resolve();
    expect(store.getState().sessions[ID_A]).toBeUndefined();
  });

  it("drops an answer that lands on a slice main re-seated meanwhile", async () => {
    const held = heldCheck();
    await hydrateWith(makeBridge({ checkGitHubDiff: held.checkGitHubDiff }), {
      sessions: [prReview(ID_A, [POSTABLE])],
      activeSessionId: ID_A,
    });
    await vi.waitFor(() => {
      expect(held.checkGitHubDiff).toHaveBeenCalled();
    });
    const reseated = slice(ID_A);
    store.setState({
      sessions: {
        ...store.getState().sessions,
        [ID_A]: {
          ...reseated,
          reviewOrigin: reseated.reviewOrigin === null ? null : { ...reseated.reviewOrigin },
        },
      },
    });
    held.answer(COMPARED);
    await Promise.resolve();
    await Promise.resolve();
    expect(slice(ID_A).githubCheck).toBeNull();
  });
});
