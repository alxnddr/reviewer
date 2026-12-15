import { describe, expect, it } from "vitest";
import {
  postableDigest,
  type GitHubPostFailure,
  type GitHubPostOutcome,
  type GitHubStatus,
  type PostedCommentState,
} from "../../../shared/github-posting";
import { NO_DISCARDS } from "../../../shared/comment-discard";
import type { Comment } from "../../../shared/review";
import { githubPostFailureMessage } from "./github-failure-message";
import type { GitHubReader } from "./github-connection";
import type { GitHubCheckState } from "./github-links";
import { postSheet, rowsIn } from "./github-post-sheet";
import {
  afterPost,
  byHandOffered,
  cardNote,
  cardNoteText,
  credentialFailure,
  editedSincePosted,
  editedSincePostedHint,
  NO_POSTING,
  pendingCount,
  postable,
  postedUrlOf,
  postRequestComments,
  canPost,
  stoppedLine,
  stopTally,
  unverifiedReason,
  withoutCredentialFailures,
  type PostingState,
} from "./github-posting";

const PR = { host: "github.com" as const, owner: "Acme", repo: "widget", number: 7 };

function comment(id: string, postableText: string | null = "For the author."): Comment {
  return {
    id,
    file: "a.ts",
    side: "additions",
    startLine: 1,
    endLine: 1,
    body: "finding",
    ...(postableText === null ? {} : { postable: postableText }),
  };
}

const A = comment("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa");
const B = comment("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb");
const BARE = comment("cccccccc-cccc-4ccc-8ccc-cccccccccccc", null);
const BLANK = comment("dddddddd-dddd-4ddd-8ddd-dddddddddddd", "   ");

const OUTSIDE_B: GitHubCheckState = {
  status: "checked",
  check: { kind: "compared", head: "a".repeat(40), outside: [B.id] },
  staleBecause: null,
};

const GH: GitHubReader = { kind: "gh", login: "octocat" };

describe("canPost", () => {
  it("is gh signed in, for a pull request, and nothing else the status can be", () => {
    expect(canPost(null, PR)).toBe(false);
    expect(canPost({ kind: "connected", login: "me" }, PR)).toBe(true);
    expect(canPost({ kind: "connected", login: "me" }, null)).toBe(false);
    for (const status of [
      { kind: "notInstalled" },
      { kind: "tooOld" },
      { kind: "signedOut" },
      { kind: "exposed", by: ["remote-debugging-port"] },
    ] satisfies GitHubStatus[]) {
      expect(canPost(status, PR)).toBe(false);
    }
  });
});

describe("what may be posted", () => {
  it("leaves out a comment with no text for the author, one on GitHub, and one outside its diff", () => {
    const posted: PostingState = {
      ...NO_POSTING,
      posted: {
        comments: { [A.id]: { state: "pending", postable: null, url: null } },
        unverified: null,
      },
    };
    expect(postable(A, NO_POSTING, null)).toBe(true);
    expect(postable(BARE, NO_POSTING, null)).toBe(false);
    expect(postable(BLANK, NO_POSTING, null)).toBe(false);
    expect(postable(A, posted, null)).toBe(false);
    expect(postable(B, NO_POSTING, OUTSIDE_B)).toBe(false);
  });

  it("leaves out a comment GitHub refused because its lines are not in GitHub's diff", () => {
    const refused: PostingState = {
      ...NO_POSTING,
      outcomes: { [A.id]: { kind: "failed", failure: { code: "lineNotInDiff" } } },
    };
    const unreachable: PostingState = {
      ...NO_POSTING,
      outcomes: { [A.id]: { kind: "failed", failure: { code: "network" } } },
    };
    expect(postable(A, refused, null)).toBe(false);
    expect(postable(A, unreachable, null)).toBe(true);
  });

  it("asks with ids and digests only", () => {
    expect(postRequestComments([A, BARE])).toEqual([
      { id: A.id, postable: postableDigest("For the author.") },
    ]);
  });
});

describe("the by-hand route on a card", () => {
  it("is offered while the window cannot post, and for a comment outside GitHub's diff", () => {
    expect(byHandOffered(A, NO_POSTING, null, false)).toBe(true);
    expect(byHandOffered(B, NO_POSTING, OUTSIDE_B, true)).toBe(true);
  });

  it("gives way to Post, and to the comment's place on GitHub", () => {
    const pending: PostingState = {
      ...NO_POSTING,
      posted: {
        comments: { [A.id]: { state: "pending", postable: null, url: null } },
        unverified: null,
      },
    };
    expect(byHandOffered(A, NO_POSTING, null, true)).toBe(false);
    expect(byHandOffered(A, pending, null, true)).toBe(false);
  });
});

describe("afterPost", () => {
  const busy: PostingState = { ...NO_POSTING, busy: true };

  it("records outcomes and states", () => {
    const next = afterPost(busy, [A.id, B.id], {
      ok: true,
      value: {
        outcomes: {
          [A.id]: { kind: "posted" },
          [B.id]: { kind: "failed", failure: { code: "lineNotInDiff" } },
        },
        state: {
          comments: { [A.id]: { state: "pending", postable: null, url: null } },
          unverified: null,
        },
        stoppedBy: null,
      },
    });
    expect(next.busy).toBe(false);
    expect(pendingCount(next)).toBe(1);
    expect(cardNote(next, B.id)).toEqual({ kind: "failed", failure: { code: "lineNotInDiff" } });
    expect(cardNote(next, A.id)).toBeNull();
    expect(next.stopped).toBeNull();
  });

  it("holds a moved head as the question, and changes nothing else", () => {
    const next = afterPost(busy, [A.id], {
      ok: false,
      failure: { code: "headMoved", head: "b".repeat(40) },
    });
    expect(next.headMoved).toEqual({ head: "b".repeat(40), ids: [A.id], submit: null });
    expect(next.outcomes).toEqual({});
  });
});

const EVERY_FAILURE: { [Code in GitHubPostFailure["code"]]: GitHubPostFailure & { code: Code } } = {
  rateLimited: { code: "rateLimited", resetAt: 0 },
  notFound: { code: "notFound" },
  unauthorized: { code: "unauthorized" },
  forbidden: { code: "forbidden" },
  unprocessable: { code: "unprocessable" },
  tooLarge: { code: "tooLarge" },
  unavailable: { code: "unavailable", status: 502 },
  timeout: { code: "timeout" },
  network: { code: "network" },
  badResponse: { code: "badResponse", status: null },
  unexpected: { code: "unexpected" },
  noToken: { code: "noToken" },
  headMoved: { code: "headMoved", head: "b".repeat(40) },
  pendingReviewConflict: { code: "pendingReviewConflict" },
  lineNotInDiff: { code: "lineNotInDiff" },
  notPullRequest: { code: "notPullRequest" },
  notPostable: { code: "notPostable" },
  changedSinceShown: { code: "changedSinceShown" },
  alreadySubmitted: { code: "alreadySubmitted" },
  notPending: { code: "notPending" },
  noRecord: { code: "noRecord" },
  recordUnreadable: { code: "recordUnreadable" },
  debuggingEnabled: { code: "debuggingEnabled" },
  pendingReviewFull: { code: "pendingReviewFull" },
  bodyTooLong: { code: "bodyTooLong" },
  submittedMeanwhile: { code: "submittedMeanwhile" },
  ownPullRequest: { code: "ownPullRequest" },
  nothingToSubmit: { code: "nothingToSubmit" },
  notAllPosted: { code: "notAllPosted" },
};

describe("failures about the credential", () => {
  it("are the ones whose sentence sends the reader to their connection, or names who could not see", () => {
    const about = Object.values(EVERY_FAILURE)
      .filter((failure) => credentialFailure(failure))
      .map((failure) => failure.code);
    expect(about).toEqual(["notFound", "unauthorized", "forbidden", "noToken"]);
  });

  it("leave the rail and the cards once a new credential can post, and nothing else does", () => {
    const refused: PostingState = {
      ...NO_POSTING,
      stopped: { failure: { code: "unauthorized" }, ids: [A.id, B.id, BARE.id, BLANK.id] },
      askedAs: { kind: "gh", login: "octocat" },
      outcomes: {
        [A.id]: { kind: "posted" },
        [B.id]: { kind: "skipped", because: { code: "unauthorized" } },
        [BARE.id]: { kind: "failed", failure: { code: "network" } },
        [BLANK.id]: { kind: "failed", failure: { code: "noToken" } },
      },
    };
    expect(withoutCredentialFailures(refused)).toEqual({
      ...refused,
      stopped: null,
      outcomes: {
        [A.id]: { kind: "posted" },
        [BARE.id]: { kind: "failed", failure: { code: "network" } },
      },
    });
  });

  it("leave a failure that is not about the credential exactly as it was", () => {
    const unreachable: PostingState = {
      ...NO_POSTING,
      stopped: { failure: { code: "network" }, ids: [A.id] },
      outcomes: { [A.id]: { kind: "failed", failure: { code: "network" } } },
    };
    expect(withoutCredentialFailures(unreachable)).toBe(unreachable);
  });
});

describe("postedUrlOf", () => {
  it("answers where GitHub put a posted comment, and nothing for one with no recorded address", () => {
    const url = "https://github.com/Acme/widget/pull/7#discussion_r1";
    const state: PostingState = {
      ...NO_POSTING,
      posted: {
        comments: {
          [A.id]: { state: "submitted", postable: null, url },
          [B.id]: { state: "pending", postable: null, url: null },
        },
        unverified: null,
      },
    };
    expect(postedUrlOf(state, A.id)).toBe(url);
    expect(postedUrlOf(state, B.id)).toBeNull();
    expect(postedUrlOf(state, "not-posted")).toBeNull();
    expect(postedUrlOf(NO_POSTING, A.id)).toBeNull();
  });
});

describe("the review's findings, in the renderer", () => {
  it("knows a postable edited since it went", () => {
    const state: PostingState = {
      ...NO_POSTING,
      posted: {
        comments: {
          [A.id]: { state: "pending", postable: postableDigest("For the author."), url: null },
        },
        unverified: null,
      },
    };
    expect(editedSincePosted(state, A)).toBe(false);
    expect(editedSincePosted(state, { ...A, postable: "Reworded." })).toBe(true);
    expect(
      editedSincePosted(
        {
          ...state,
          posted: {
            comments: { [A.id]: { state: "pending", postable: null, url: null } },
            unverified: null,
          },
        },
        { ...A, postable: "Reworded." },
      ),
    ).toBe(false);
  });

  it("tells the reader to remove a pending draft and post again while Remove draft is offered", () => {
    expect(editedSincePostedHint("pending", true)).toBe(
      "GitHub has the text from before your edit. Remove the draft, then post the new text.",
    );
  });

  it("says what a pending draft holds, and what posting again needs, while Reviewer cannot post", () => {
    expect(editedSincePostedHint("pending", false)).toBe(
      "The draft on GitHub has the text from before your edit. Once Reviewer can post here, you can remove the draft and post the new text.",
    );
  });

  it("sends a submitted comment's edit to GitHub, whatever Reviewer can post", () => {
    const submitted =
      "The comment on GitHub has the text from before your edit. Reviewer cannot change a submitted comment, so edit it on GitHub.";
    expect(editedSincePostedHint("submitted", true)).toBe(submitted);
    expect(editedSincePostedHint("submitted", false)).toBe(submitted);
  });

  it("says the states were not checked, only when there are states to doubt", () => {
    expect(unverifiedReason(NO_POSTING)).toBeNull();
    expect(
      unverifiedReason({
        ...NO_POSTING,
        posted: { comments: {}, unverified: { code: "network" } },
      }),
    ).toBeNull();
    expect(
      unverifiedReason({
        ...NO_POSTING,
        posted: {
          comments: { [A.id]: { state: "pending", postable: null, url: null } },
          unverified: { code: "network" },
        },
      }),
    ).toEqual({ code: "network" });
  });

  const RATE_LIMITED = { code: "rateLimited", resetAt: 0, scope: "token" } as const;
  const C = comment("eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee");
  const D = comment("ffffffff-ffff-4fff-8fff-ffffffffffff");
  const SIGN_IN_LOST: GitHubPostFailure = { code: "unauthorized" };
  const SUBMITTED_MEANWHILE: GitHubPostFailure = { code: "submittedMeanwhile" };
  const GH_READER = { kind: "gh", login: "octocat" } as const;
  const SIGN_IN_WAY_OUT = "Run gh auth login in Terminal.";

  function stoppedPost(
    ids: readonly string[],
    outcomes: Record<string, GitHubPostOutcome>,
    onGitHub: Record<string, PostedCommentState>,
    failure: GitHubPostFailure = RATE_LIMITED,
  ): PostingState {
    const comments = Object.fromEntries(
      Object.entries(onGitHub).map(([id, state]) => [id, { state, postable: null, url: null }]),
    );
    return afterPost({ ...NO_POSTING, busy: true }, ids, {
      ok: true,
      value: { outcomes, state: { comments, unverified: null }, stoppedBy: failure },
    });
  }

  const onGitHubCount = (posting: PostingState, ids: readonly string[]): number =>
    rowsIn(
      postSheet({
        comments: [A, B, C, D],
        posting,
        check: null,
        discards: NO_DISCARDS,
        conversations: null,
        canPostHere: true,
      }).rows,
      "onGitHub",
    ).filter((row) => ids.includes(row.comment.id)).length;

  it("keeps what stopped a batch at its first write, says nothing went, and notes the cards it did not reach", () => {
    const next = stoppedPost(
      [A.id, B.id],
      {
        [A.id]: { kind: "failed", failure: RATE_LIMITED },
        [B.id]: { kind: "skipped", because: RATE_LIMITED },
      },
      {},
    );
    expect(next.stopped).toEqual({ failure: RATE_LIMITED, ids: [A.id, B.id] });
    expect(stopTally(next, [A.id, B.id])).toEqual({ onGitHub: 0, notPosted: 1, neverTried: 1 });
    expect(stoppedLine(next, GH)).toBe(githubPostFailureMessage(RATE_LIMITED, GH));
    expect(cardNote(next, B.id)).toEqual({ kind: "skipped", because: RATE_LIMITED });
    expect(cardNoteText(cardNote(next, B.id), false, GH)?.hint).toBe(
      `The batch stopped before this comment. ${githubPostFailureMessage(RATE_LIMITED, GH)}`,
    );
  });

  it("says nothing was posted when gh's sign-in stopped a batch at its first write", () => {
    const next = stoppedPost(
      [A.id, B.id, C.id],
      {
        [A.id]: { kind: "failed", failure: SIGN_IN_LOST },
        [B.id]: { kind: "skipped", because: SIGN_IN_LOST },
        [C.id]: { kind: "skipped", because: SIGN_IN_LOST },
      },
      {},
      SIGN_IN_LOST,
    );
    expect(stoppedLine(next, GH_READER)).toBe(
      `gh's sign-in stopped working, so nothing was posted. ${SIGN_IN_WAY_OUT}`,
    );
  });

  it("says how many are on GitHub and that the other is not when gh's sign-in stopped a batch at its last write", () => {
    const next = stoppedPost(
      [A.id, B.id, C.id],
      {
        [A.id]: { kind: "posted" },
        [B.id]: { kind: "posted" },
        [C.id]: { kind: "failed", failure: SIGN_IN_LOST },
      },
      { [A.id]: "pending", [B.id]: "pending" },
      SIGN_IN_LOST,
    );
    expect(onGitHubCount(next, [A.id, B.id, C.id])).toBe(2);
    expect(stoppedLine(next, GH_READER)).toBe(
      `2 of 3 comments are on GitHub. The other one is not. gh's sign-in stopped working. ${SIGN_IN_WAY_OUT}`,
    );
  });

  it("says how many are on GitHub, how many are not and how many were never tried when a batch stopped partway", () => {
    const next = stoppedPost(
      [A.id, B.id, C.id, D.id],
      {
        [A.id]: { kind: "posted" },
        [B.id]: { kind: "failed", failure: RATE_LIMITED },
        [C.id]: { kind: "skipped", because: RATE_LIMITED },
        [D.id]: { kind: "skipped", because: RATE_LIMITED },
      },
      { [A.id]: "pending" },
    );
    expect(stoppedLine(next, GH)).toBe(
      `1 of 4 comments is on GitHub. 1 is not, and 2 were never tried. ${githubPostFailureMessage(RATE_LIMITED, GH)}`,
    );
    expect(cardNoteText(cardNote(next, C.id), false, GH)?.hint).toBe(
      `The batch stopped before this comment. ${githubPostFailureMessage(RATE_LIMITED, GH)}`,
    );
  });

  it("says the comment was not posted when gh's sign-in refused one card's Post", () => {
    const refusedBeforeWriting = afterPost({ ...NO_POSTING, busy: true }, [A.id], {
      ok: false,
      failure: SIGN_IN_LOST,
    });
    const refusedAtTheWrite = stoppedPost(
      [A.id],
      { [A.id]: { kind: "failed", failure: SIGN_IN_LOST } },
      {},
      SIGN_IN_LOST,
    );
    for (const next of [refusedBeforeWriting, refusedAtTheWrite]) {
      expect(stoppedLine(next, GH_READER)).toBe(
        `gh's sign-in stopped working, so the comment was not posted. ${SIGN_IN_WAY_OUT}`,
      );
    }
  });

  it("counts only the comments the post was asked about", () => {
    const earlier: PostingState = {
      ...NO_POSTING,
      posted: {
        comments: { [A.id]: { state: "pending", postable: null, url: null } },
        unverified: null,
      },
      outcomes: { [A.id]: { kind: "posted" } },
    };
    const next = afterPost(earlier, [B.id], {
      ok: true,
      value: {
        outcomes: { [B.id]: { kind: "failed", failure: RATE_LIMITED } },
        state: {
          comments: { [A.id]: { state: "pending", postable: null, url: null } },
          unverified: null,
        },
        stoppedBy: RATE_LIMITED,
      },
    });
    expect(stopTally(next, [B.id])).toEqual({ onGitHub: 0, notPosted: 1, neverTried: 0 });
    expect(stoppedLine(next, GH)).toBe(githubPostFailureMessage(RATE_LIMITED, GH));
  });

  it("says the reason alone when a batch's last write met a review submitted meanwhile, which took that comment", () => {
    const next = stoppedPost(
      [A.id, B.id, C.id],
      {
        [A.id]: { kind: "posted" },
        [B.id]: { kind: "posted" },
        [C.id]: { kind: "failed", failure: SUBMITTED_MEANWHILE },
      },
      { [A.id]: "pending", [B.id]: "pending", [C.id]: "submitted" },
      SUBMITTED_MEANWHILE,
    );
    expect(onGitHubCount(next, [A.id, B.id, C.id])).toBe(3);
    expect(stoppedLine(next, GH_READER)).toBe(
      githubPostFailureMessage(SUBMITTED_MEANWHILE, GH_READER),
    );
  });

  it("counts the comment a review submitted meanwhile took at a middle write, and the one never tried", () => {
    const next = stoppedPost(
      [A.id, B.id, C.id],
      {
        [A.id]: { kind: "posted" },
        [B.id]: { kind: "failed", failure: SUBMITTED_MEANWHILE },
        [C.id]: { kind: "skipped", because: SUBMITTED_MEANWHILE },
      },
      { [A.id]: "pending", [B.id]: "submitted" },
      SUBMITTED_MEANWHILE,
    );
    expect(onGitHubCount(next, [A.id, B.id, C.id])).toBe(2);
    expect(stoppedLine(next, GH_READER)).toBe(
      `2 of 3 comments are on GitHub. The other one was never tried. ${githubPostFailureMessage(SUBMITTED_MEANWHILE, GH_READER)}`,
    );
  });

  it("counts a comment that was already pending as on GitHub", () => {
    const next = stoppedPost(
      [A.id, B.id, C.id],
      {
        [A.id]: { kind: "alreadyPending" },
        [B.id]: { kind: "posted" },
        [C.id]: { kind: "failed", failure: SIGN_IN_LOST },
      },
      { [A.id]: "pending", [B.id]: "pending" },
      SIGN_IN_LOST,
    );
    expect(onGitHubCount(next, [A.id, B.id, C.id])).toBe(2);
    expect(stoppedLine(next, GH_READER)).toBe(
      `2 of 3 comments are on GitHub. The other one is not. gh's sign-in stopped working. ${SIGN_IN_WAY_OUT}`,
    );
  });

  it("says the submitted-meanwhile reason of no comment but the one being added", () => {
    expect(githubPostFailureMessage(SUBMITTED_MEANWHILE, GH_READER)).not.toMatch(/this comment/iu);
  });
  it("hands a card's selector the stored outcome itself, so React sees a stable snapshot", () => {
    const state: PostingState = {
      ...NO_POSTING,
      outcomes: { [A.id]: { kind: "failed", failure: { code: "network" } } },
    };
    expect(cardNote(state, A.id)).toBe(state.outcomes[A.id]);
    expect(cardNote(state, A.id)).toBe(cardNote(state, A.id));
  });

  it("says 'Not in GitHub's diff' once, not twice", () => {
    const note = { kind: "failed", failure: { code: "lineNotInDiff" } } as const;
    expect(cardNoteText(note, true, GH)).toBeNull();
    expect(cardNoteText(note, false, GH)?.label).toBe("Not in GitHub's diff");
  });
});

it("says nothing as stopped while a post waits on a moved head", () => {
  const posting = afterPost({ ...NO_POSTING, busy: true }, [A.id], {
    ok: false,
    failure: EVERY_FAILURE.headMoved,
  });
  expect(stoppedLine(posting, GH)).toBeNull();
});
