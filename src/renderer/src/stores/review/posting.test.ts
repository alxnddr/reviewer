import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  postableDigest,
  type GitHubPostResponse,
  type GitHubStatus,
} from "../../../../shared/github-posting";
import type { Comment, ReviewOrigin } from "../../../../shared/review";
import { NO_POSTING } from "../../lib/github-posting";
import { stubBridge } from "../__fixtures__/bridge";
import { connectedAs } from "../__fixtures__/github";
import { createReviewStore, createSessionSlice, type ReviewStore } from "../review";

// The posting slice's half of Layer C: what it sends main and in what order, and what it does
// with each kind of answer. Main's half — what is actually posted — is `main/github/posting.ts`'s
// suite; this one holds the renderer to sending ids and digests, never bodies, and to sending a
// pending edit *before* the post that must see it.

const SESSION = "11111111-1111-4111-8111-111111111111";
const HEAD = "a".repeat(40);
const MOVED = "b".repeat(40);

const ORIGIN: ReviewOrigin = {
  repo: { path: "/repo", name: "repo" },
  base: "main",
  head: HEAD,
  patch: null,
  reviewedHead: HEAD,
  pr: { host: "github.com", owner: "acme", repo: "widget", number: 7 },
};

function comment(id: string, postable: string | null): Comment {
  return {
    id,
    file: "README",
    side: "additions",
    startLine: 1,
    endLine: 1,
    body: "finding",
    ...(postable === null ? {} : { postable }),
  };
}

/** Who the posts here are asked as: the reader's gh, as the window held it. */
const AS_GH = { kind: "gh", login: "octocat" } as const;

const A = comment("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", "Text for A.");
const B = comment("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", "Text for B.");
const BARE = comment("cccccccc-cccc-4ccc-8ccc-cccccccccccc", null);

let store: ReviewStore;

beforeEach(() => {
  store = createReviewStore();
  store.setState({
    activeSessionId: SESSION,
    sessions: {
      [SESSION]: createSessionSlice(
        { id: SESSION, repo: ORIGIN.repo },
        { needsDerive: false, comments: [A, B, BARE], reviewOrigin: ORIGIN },
      ),
    },
  });
});

afterEach(() => {
  store.getState().cancelWriteBacks();
  vi.unstubAllGlobals();
});

function posting() {
  return store.getState().sessions[SESSION]?.posting ?? NO_POSTING;
}

describe("postComments", () => {
  it("sends a pending edit first, then ids and digests of the text on screen — never a body", async () => {
    const order: string[] = [];
    const bridge = stubBridge({
      updateSession: vi.fn(() => {
        order.push("updateSession");
        return Promise.resolve();
      }),
      postGitHubComments: vi.fn(() => {
        order.push("post");
        return Promise.resolve<GitHubPostResponse>({
          ok: true,
          value: {
            outcomes: { [A.id]: { kind: "posted" } },
            state: {
              comments: { [A.id]: { state: "pending", postable: null, url: null } },
              unverified: null,
            },
            stoppedBy: null,
          },
        });
      }),
    });
    store.getState().editComment(A.id, "postable", "Edited for the author.");
    await store.getState().postComments([A.id], AS_GH);
    expect(order).toEqual(["updateSession", "post"]);
    expect(bridge.postGitHubComments).toHaveBeenCalledWith({
      sessionId: SESSION,
      comments: [{ id: A.id, postable: postableDigest("Edited for the author.") }],
    });
    expect(JSON.stringify(vi.mocked(bridge.postGitHubComments).mock.calls)).not.toContain(
      "Edited for the author",
    );
    expect(posting().posted?.comments[A.id]?.state).toBe("pending");
    expect(posting().busy).toBe(false);
  });

  it("holds a moved head as a question, and posts over exactly that head when answered yes", async () => {
    const post = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, failure: { code: "headMoved", head: MOVED } })
      .mockResolvedValueOnce({
        ok: true,
        value: { outcomes: {}, state: { comments: {}, unverified: null }, stoppedBy: null },
      });
    stubBridge({ postGitHubComments: post });
    await store.getState().postComments([A.id, B.id], AS_GH);
    expect(posting().headMoved).toEqual({ head: MOVED, ids: [A.id, B.id], submit: null });
    await store.getState().confirmHeadMoved();
    expect(post).toHaveBeenLastCalledWith(
      expect.objectContaining({ acceptHead: MOVED, comments: expect.any(Array) }),
    );
    expect(posting().headMoved).toBeNull();
  });

  it("submits again, not posts, when a submit's moved head is answered yes", async () => {
    const post = vi.fn();
    const submit = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, failure: { code: "headMoved", head: MOVED } })
      .mockResolvedValueOnce({
        ok: true,
        value: {
          post: { outcomes: {}, state: { comments: {}, unverified: null }, stoppedBy: null },
          notSubmitted: null,
        },
      });
    stubBridge({ postGitHubComments: post, submitGitHubReview: submit });
    const choice = { submitAs: "requestChanges" as const, summary: "Split it, please." };
    await store.getState().submitReview([A.id], choice, AS_GH);
    expect(posting().headMoved?.submit).toEqual(choice);
    await store.getState().confirmHeadMoved();
    expect(post).not.toHaveBeenCalled();
    expect(submit).toHaveBeenLastCalledWith(
      expect.objectContaining({
        acceptHead: MOVED,
        submitAs: "requestChanges",
        summary: "Split it, please.",
      }),
    );
    expect(posting().submission).toEqual({
      phase: "submitted",
      submitAs: "requestChanges",
      comments: 0,
    });
  });

  it("answered no, posts nothing", async () => {
    const post = vi
      .fn()
      .mockResolvedValue({ ok: false, failure: { code: "headMoved", head: MOVED } });
    stubBridge({ postGitHubComments: post });
    await store.getState().postComments([A.id], AS_GH);
    store.getState().dismissHeadMoved();
    expect(posting().headMoved).toBeNull();
    expect(post).toHaveBeenCalledTimes(1);
  });

  it("notes a failure that stopped the post on every card it was about", async () => {
    stubBridge({
      postGitHubComments: vi.fn().mockResolvedValue({ ok: false, failure: { code: "noToken" } }),
    });
    await store.getState().postComments([A.id], AS_GH);
    expect(posting().stopped?.failure).toEqual({ code: "noToken" });
    expect(posting().outcomes[A.id]).toEqual({ kind: "failed", failure: { code: "noToken" } });
  });

  it("keeps who the post was asked as, and asks a confirmed moved head as the same", async () => {
    const post = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, failure: { code: "headMoved", head: MOVED } })
      .mockResolvedValueOnce({ ok: false, failure: { code: "unauthorized" } });
    stubBridge({ postGitHubComments: post });
    await store.getState().postComments([A.id], AS_GH);
    expect(posting().askedAs).toEqual(AS_GH);
    await store.getState().confirmHeadMoved();
    expect(post).toHaveBeenCalledTimes(2);
    expect(posting().stopped?.failure).toEqual({ code: "unauthorized" });
    expect(posting().askedAs).toEqual(AS_GH);
  });

  it("turns an IPC that threw into a typed failure, never a rejection", async () => {
    stubBridge({ postGitHubComments: vi.fn().mockRejectedValue(new Error("boom")) });
    vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(store.getState().postComments([A.id], AS_GH)).resolves.toBeUndefined();
    expect(posting().stopped?.failure).toEqual({ code: "unexpected" });
    expect(posting().busy).toBe(false);
  });
});

describe("removePendingComment", () => {
  it("replaces the posted states with main's answer", async () => {
    stubBridge({
      deleteGitHubPendingComment: vi.fn().mockResolvedValue({
        ok: true,
        value: { comments: {}, unverified: null },
      }),
    });
    await store.getState().removePendingComment(A.id, AS_GH);
    expect(posting().posted).toEqual({ comments: {}, unverified: null });
  });

  it("re-reads the states when main says it is not pending any more", async () => {
    const bridge = stubBridge({
      deleteGitHubPendingComment: vi
        .fn()
        .mockResolvedValue({ ok: false, failure: { code: "notPending" } }),
      getGitHubPosted: vi.fn().mockResolvedValue({
        ok: true,
        value: {
          comments: { [A.id]: { state: "submitted", postable: null, url: null } },
          unverified: null,
        },
      }),
    });
    await store.getState().removePendingComment(A.id, AS_GH);
    expect(bridge.getGitHubPosted).toHaveBeenCalledWith({ sessionId: SESSION });
    expect(posting().posted?.comments[A.id]?.state).toBe("submitted");
  });
});

describe("refreshPosted", () => {
  it("(C7) keeps the states on screen when main cannot check them, and says so", async () => {
    stubBridge({
      getGitHubPosted: vi
        .fn()
        .mockResolvedValueOnce({
          ok: true,
          value: {
            comments: { [A.id]: { state: "pending", postable: null, url: null } },
            unverified: null,
          },
        })
        .mockResolvedValueOnce({ ok: false, failure: { code: "recordUnreadable" } }),
    });
    await store.getState().refreshPosted(SESSION);
    await store.getState().refreshPosted(SESSION);
    expect(posting().posted).toEqual({
      comments: { [A.id]: { state: "pending", postable: null, url: null } },
      unverified: { code: "recordUnreadable" },
    });
  });
});

describe("recheckWithToken", () => {
  it("asks again, with the new token, about every open review of a pull request it covers", async () => {
    const bridge = stubBridge();
    await store.getState().recheckWithToken("ACME");
    expect(bridge.checkGitHubDiff).toHaveBeenCalledTimes(1);
    expect(bridge.getGitHubPosted).toHaveBeenCalledWith({ sessionId: SESSION });
  });

  it("leaves reviews of other owners alone", async () => {
    const bridge = stubBridge();
    await store.getState().recheckWithToken("someone-else");
    expect(bridge.checkGitHubDiff).not.toHaveBeenCalled();
    expect(bridge.getGitHubPosted).not.toHaveBeenCalled();
  });
});

describe("dropCredentialFailures", () => {
  const READY = connectedAs("octocat");
  const SIGNED_OUT: GitHubStatus = { kind: "signedOut" };

  /** A post refused because GitHub did not accept gh's sign-in, as the rail and a card hold it. */
  async function refusedSignIn(): Promise<void> {
    stubBridge({
      postGitHubComments: vi
        .fn()
        .mockResolvedValue({ ok: false, failure: { code: "unauthorized" } }),
    });
    await store.getState().postComments([A.id], AS_GH);
  }

  it("forgets a refused sign-in, on the rail and the card, once gh can post again", async () => {
    await refusedSignIn();
    store.getState().dropCredentialFailures(READY);
    expect(posting().stopped).toBeNull();
    expect(posting().outcomes).toEqual({});
  });

  it("keeps it while the connection still cannot post to the pull request", async () => {
    await refusedSignIn();
    const before = posting();
    store.getState().dropCredentialFailures(SIGNED_OUT);
    expect(posting()).toBe(before);
  });

  it("keeps a failure that is not about the credential", async () => {
    stubBridge({
      postGitHubComments: vi.fn().mockResolvedValue({ ok: false, failure: { code: "network" } }),
    });
    await store.getState().postComments([A.id], AS_GH);
    store.getState().dropCredentialFailures(READY);
    expect(posting().stopped?.failure).toEqual({ code: "network" });
    expect(posting().outcomes[A.id]).toEqual({ kind: "failed", failure: { code: "network" } });
  });
});
