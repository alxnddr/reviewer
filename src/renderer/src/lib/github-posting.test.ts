import { describe, expect, it } from "vitest";
import {
  postableDigest,
  type GitHubPostFailure,
  type GitHubPostOutcome,
  type GitHubStatus,
  type PostedCommentState,
  type ReviewSubmission,
} from "../../../shared/github-posting";
import { NO_DISCARDS, withDiscard } from "../../../shared/comment-discard";
import { POST_BATCH_MAX } from "../../../shared/github-posting";
import type { Comment } from "../../../shared/review";
import { githubPostFailureMessage } from "./github-failure-message";
import type { GitHubReader } from "./github-connection";
import type { GitHubCheckState } from "./github-links";
import {
  afterPost,
  afterSubmit,
  byHandOffered,
  cardNote,
  cardNoteText,
  conversationNote,
  credentialFailure,
  editedSincePosted,
  editedSincePostedHint,
  NO_POSTING,
  pendingCount,
  postable,
  postAllBatch,
  postBatchLabel,
  postedUrlOf,
  postRequestComments,
  postSheet,
  rowsIn,
  canPost,
  stoppedLine,
  stopTally,
  submitPanel,
  submittedSentence,
  unverifiedReason,
  withoutCredentialFailures,
  type PostingState,
  type PostSheet,
  type PostSheetInput,
} from "./github-posting";

// What the screen offers for posting: whether gh can post at all, which comments Post all sends, what a post's answer does to the state. Main decides again; these decide what is
// drawn.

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

/** Who a post was made as, where the words do not depend on it. */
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

describe("the Post to GitHub sheet", () => {
  // Marks key on a comment's content (`commentFingerprint`), so each finding has its own body.
  const [ONE, TWO, THREE, FOUR] = ["one", "two", "three", "four"].map((body, i) => ({
    ...comment(`eeeeeee${i}-eeee-4eee-8eee-eeeeeeeeeeee`),
    body,
    startLine: i + 1,
    endLine: i + 1,
  }));
  if (ONE === undefined || TWO === undefined || THREE === undefined || FOUR === undefined) {
    throw new Error("four comments");
  }

  const sheetOf = (overrides: Partial<PostSheetInput> = {}) =>
    postSheet({
      comments: [ONE, TWO, THREE, FOUR],
      posting: NO_POSTING,
      check: null,
      discards: NO_DISCARDS,
      conversations: null,
      canPostHere: true,
      ...overrides,
    });

  /** Each row as its group and comment id, the shape a test compares. */
  const groups = (sheet: PostSheet): [string, string][] =>
    sheet.rows.map((row) => [row.group, row.comment.id]);

  /** The state main answers after posting `ids` as pending drafts. */
  const postedAs = (ids: readonly string[], before: PostingState = NO_POSTING): PostingState =>
    afterPost({ ...before, busy: true }, ids, {
      ok: true,
      value: {
        outcomes: Object.fromEntries(ids.map((id) => [id, { kind: "posted" } as const])),
        state: {
          comments: {
            ...before.posted?.comments,
            ...Object.fromEntries(
              ids.map((id) => [id, { state: "pending" as const, postable: null, url: null }]),
            ),
          },
          unverified: null,
        },
        stoppedBy: null,
      },
    });

  it("lists every comment with text for the author, in the review's order, and nothing else", () => {
    const sheet = sheetOf({ comments: [ONE, BARE, TWO, BLANK] });
    expect(groups(sheet)).toEqual([
      ["ready", ONE.id],
      ["ready", TWO.id],
    ]);
    expect(sheet.batch).toEqual([ONE, TWO]);
    expect(sheet.readyCount).toBe(2);
  });

  it("is what the primary button sends: its Ready group, by construction", () => {
    const sheet = sheetOf({ discards: withDiscard(NO_DISCARDS, TWO, { note: null }) });
    expect(sheet.batch).toEqual(rowsIn(sheet.rows, "ready").map((row) => row.comment));
    expect(postAllBatch(sheet.rows)).toEqual(sheet.batch);
  });

  it("holds back what the reader discarded, with a note or without", () => {
    let discards = withDiscard(NO_DISCARDS, ONE, { note: null });
    discards = withDiscard(discards, TWO, { note: "Not worth raising." });
    const sheet = sheetOf({ discards });
    expect(rowsIn(sheet.rows, "heldBack").map((row) => row.comment.id)).toEqual([ONE.id, TWO.id]);
    expect(sheet.batch.map((c) => c.id)).toEqual([THREE.id, FOUR.id]);
    expect(rowsIn(sheet.rows, "heldBack").every((row) => row.actions.join() === "include")).toBe(
      true,
    );
  });

  it("moves a comment from Ready to On GitHub once it is posted", () => {
    const after = sheetOf({ posting: postedAs([TWO.id]) });
    expect(groups(after)).toEqual([
      ["ready", ONE.id],
      ["onGitHub", TWO.id],
      ["ready", THREE.id],
      ["ready", FOUR.id],
    ]);
    expect(after.pending).toBe(1);
    expect(rowsIn(after.rows, "onGitHub")[0]?.actions).toEqual(["removeDraft"]);
  });

  it("posts one, then sends only the rest: nothing is offered twice", () => {
    const one = postedAs([ONE.id]);
    const rest = sheetOf({ posting: one }).batch.map((c) => c.id);
    expect(rest).toEqual([TWO.id, THREE.id, FOUR.id]);
    const all = postedAs(rest, one);
    const sheet = sheetOf({ posting: all });
    expect(sheet.batch).toEqual([]);
    expect(sheet.readyCount).toBe(0);
    expect(sheet.pending).toBe(4);
    expect(rowsIn(sheet.rows, "onGitHub").map((row) => row.comment.id)).toEqual([
      ONE.id,
      TWO.id,
      THREE.id,
      FOUR.id,
    ]);
  });

  it("includes a held-back comment again once it is restored, and only it", () => {
    const held = withDiscard(NO_DISCARDS, THREE, { note: null });
    const posting = postedAs([ONE.id, TWO.id, FOUR.id]);
    expect(sheetOf({ discards: held, posting }).batch).toEqual([]);
    const included = withDiscard(held, THREE, null);
    expect(sheetOf({ discards: included, posting }).batch).toEqual([THREE]);
  });

  it("says a pending comment was edited after it went, and offers to remove the draft", () => {
    const posting: PostingState = {
      ...NO_POSTING,
      posted: {
        comments: {
          [ONE.id]: { state: "pending", postable: postableDigest("Before the edit."), url: null },
        },
        unverified: null,
      },
    };
    const [row] = rowsIn(sheetOf({ posting }).rows, "onGitHub");
    expect(row).toEqual({
      group: "onGitHub",
      comment: ONE,
      state: "pending",
      url: null,
      edited: true,
      actions: ["removeDraft"],
    });
  });

  it("offers nothing on a submitted comment", () => {
    const url = "https://github.com/Acme/widget/pull/7#discussion_r1";
    const posting: PostingState = {
      ...NO_POSTING,
      posted: {
        comments: { [ONE.id]: { state: "submitted", postable: null, url } },
        unverified: null,
      },
    };
    const [row] = rowsIn(sheetOf({ posting }).rows, "onGitHub");
    expect(row).toMatchObject({ state: "submitted", url, actions: [] });
  });

  it("cannot post a comment outside GitHub's diff, whether the check said so or GitHub refused it", () => {
    const outsideTwo: GitHubCheckState = {
      status: "checked",
      check: { kind: "compared", head: "a".repeat(40), outside: [TWO.id] },
      staleBecause: null,
    };
    const refusedThree: PostingState = {
      ...NO_POSTING,
      outcomes: { [THREE.id]: { kind: "failed", failure: { code: "lineNotInDiff" } } },
    };
    const sheet = sheetOf({ check: outsideTwo, posting: refusedThree });
    expect(rowsIn(sheet.rows, "cannotPost")).toEqual([
      { group: "cannotPost", comment: TWO, actions: [] },
      { group: "cannotPost", comment: THREE, actions: [] },
    ]);
    expect(sheet.batch).toEqual([ONE, FOUR]);
  });

  it("keeps a comment whose post failed for another reason ready, with what stopped it", () => {
    const failed = { kind: "failed", failure: { code: "network" } } as const;
    const posting: PostingState = { ...NO_POSTING, outcomes: { [ONE.id]: failed } };
    const [row] = rowsIn(sheetOf({ posting }).rows, "ready");
    expect(row).toMatchObject({ comment: ONE, lastFailure: failed, actions: ["holdBack", "post"] });
    expect(sheetOf({ posting }).batch[0]).toBe(ONE);
  });

  it("lists every row but offers no Post or Remove draft where the window cannot post", () => {
    const posting = postedAs([ONE.id]);
    const sheet = sheetOf({ posting, canPostHere: false });
    expect(sheet.rows.map((row) => [row.group, row.actions])).toEqual([
      ["onGitHub", []],
      ["ready", ["holdBack"]],
      ["ready", ["holdBack"]],
      ["ready", ["holdBack"]],
    ]);
  });

  it("sends one post's worth at a time, and says how many of how many", () => {
    const many = Array.from({ length: POST_BATCH_MAX + 30 }, (_, i) =>
      comment(`0000000${i % 10}-0000-4000-8000-${String(i).padStart(12, "0")}`),
    );
    const sheet = sheetOf({ comments: many });
    expect(sheet.batch).toHaveLength(POST_BATCH_MAX);
    expect(sheet.readyCount).toBe(POST_BATCH_MAX + 30);
    expect(postBatchLabel(sheet.batch.length, sheet.readyCount)).toBe(
      `Post ${POST_BATCH_MAX} of ${POST_BATCH_MAX + 30}`,
    );
    expect(postBatchLabel(3, 3)).toBe("Post 3 as drafts");
    expect(postBatchLabel(1, 1)).toBe("Post 1 as a draft");
  });

  it("names other people's open conversations on a row's lines", () => {
    const reviewedHead = "a".repeat(40);
    const thread = (line: number, author: string) => ({
      path: "a.ts",
      side: "RIGHT" as const,
      resolved: false,
      outdated: false,
      lines: { start: line, end: line },
      original: null,
      author,
      bot: false,
      url: `https://github.com/Acme/widget/pull/7#discussion_r${line}`,
    });
    const sheet = sheetOf({
      conversations: {
        threads: [thread(2, "lee"), thread(2, "kim"), thread(4, "me")],
        head: reviewedHead,
        reviewedHead,
        me: "me",
      },
    });
    const notes = sheet.rows.map((row) =>
      row.group === "ready" ? conversationNote(row.conversations) : null,
    );
    expect(notes).toEqual([
      null,
      { text: "lee and kim have open conversations here", url: thread(2, "lee").url },
      null,
      { text: "You have an open conversation here", url: thread(4, "me").url },
    ]);
    expect(conversationNote([{ label: "a.ts:2", author: "lee", url: null }])).toEqual({
      text: "lee has an open conversation here",
      url: null,
    });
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

/** One failure of every code; a new code is a compile error here until it is listed. */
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
  it("(C5) knows a postable edited since it went", () => {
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
    // A record with no digest claims nothing.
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

  it("(C7) says the states were not checked, only when there are states to doubt", () => {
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

  /** Main's answer to a post of `ids` that `failure` stopped: each comment's outcome, and the
   * posted state main reports with them, which holds a comment once GitHub does, whatever its
   * outcome's kind. */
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

  /** How many of `ids` the sheet lists under On GitHub. */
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

  it("(C8) keeps what stopped a batch at its first write, says nothing went, and notes the cards it did not reach", () => {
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
    // None of it is on GitHub, so the rail says what a post refused before it began says.
    expect(stoppedLine(next, GH)).toBe(githubPostFailureMessage(RATE_LIMITED, GH));
    expect(cardNote(next, B.id)).toEqual({ kind: "skipped", because: RATE_LIMITED });
    expect(cardNoteText(cardNote(next, B.id), false, GH)?.hint).toBe(
      `The batch stopped before this comment. ${githubPostFailureMessage(RATE_LIMITED, GH)}`,
    );
  });

  it("(C8) says nothing was posted when gh's sign-in stopped a batch at its first write", () => {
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

  it("(C8) says how many are on GitHub and that the other is not when gh's sign-in stopped a batch at its last write", () => {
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

  it("(C8) says how many are on GitHub, how many are not and how many were never tried when a batch stopped partway", () => {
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
    // The cards it did not reach say so, in the words the line uses.
    expect(cardNoteText(cardNote(next, C.id), false, GH)?.hint).toBe(
      `The batch stopped before this comment. ${githubPostFailureMessage(RATE_LIMITED, GH)}`,
    );
  });

  it("(C8) says the comment was not posted when gh's sign-in refused one card's Post", () => {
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

  it("(C8) counts only the comments the post was asked about", () => {
    // A comment on GitHub from an earlier post, and an outcome kept from it, are not this post's.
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
    // A card the batch never reached carries the same reason under "The batch stopped before this
    // comment", so the reason must not say "this comment" went out.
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

  it("(C11e) says 'Not in GitHub's diff' once, not twice", () => {
    const note = { kind: "failed", failure: { code: "lineNotInDiff" } } as const;
    expect(cardNoteText(note, true, GH)).toBeNull();
    expect(cardNoteText(note, false, GH)?.label).toBe("Not in GitHub's diff");
  });
});

/** How main can end a post with each code (`main/github/posting.ts`), which decides how the
 * exhaustive suite below asks with it. A new code is a compile error here until it is placed.
 *
 * - `write`: GitHub's answer to a thread write, which stops the batch there (`stoppedBy`); the same
 *   codes can also refuse a post before any write (the pull request, its diff or the pending
 *   review could not be read).
 * - `tookTheComment`: a thread write GitHub took into a review the reader had just submitted.
 * - `refusal`: only a refusal before any write.
 * - `question`: the head moved; the post waits for the reader and nothing is said as stopped.
 * - `perComment`: one comment's outcome, which never stops a post. */
const ENDS: {
  [Code in GitHubPostFailure["code"]]:
    | "write"
    | "tookTheComment"
    | "refusal"
    | "question"
    | "perComment";
} = {
  rateLimited: "write",
  notFound: "write",
  unauthorized: "write",
  forbidden: "write",
  unprocessable: "write",
  tooLarge: "write",
  unavailable: "write",
  timeout: "write",
  network: "write",
  badResponse: "write",
  unexpected: "write",
  submittedMeanwhile: "tookTheComment",
  noToken: "refusal",
  pendingReviewConflict: "refusal",
  notPullRequest: "refusal",
  notPostable: "refusal",
  changedSinceShown: "refusal",
  noRecord: "refusal",
  recordUnreadable: "refusal",
  debuggingEnabled: "refusal",
  pendingReviewFull: "refusal",
  headMoved: "question",
  lineNotInDiff: "perComment",
  alreadySubmitted: "perComment",
  notPending: "perComment",
  bodyTooLong: "perComment",
  ownPullRequest: "refusal",
  nothingToSubmit: "refusal",
  notAllPosted: "refusal",
};

describe("the stopped post's line against the sheet, every way a post of one to three can end", () => {
  // The line on the rail's foot and over the sheet has been wrong three times, each time in a case
  // the fix before it got right, each time found by setting it beside the sheet. So this suite
  // sets it beside the sheet in every case: every outcome a comment can have, for a post of one,
  // two and three, built through `afterPost` from an answer the way main gives it, and the line
  // read back as numbers and held to what `postSheet` lists, by group, for the comments asked.

  const ASKED = [
    comment("11111111-1111-4111-8111-111111111111"),
    comment("22222222-2222-4222-8222-222222222222"),
    comment("33333333-3333-4333-8333-333333333333"),
  ];
  /** A comment the post was not asked about, already on GitHub from an earlier one. */
  const EARLIER = comment("44444444-4444-4444-8444-444444444444");
  const READERS: readonly GitHubReader[] = [{ kind: "gh", login: "octocat" }, { kind: "nobody" }];

  const FAILS_ONE_COMMENT: ReadonlySet<(typeof ENDS)[GitHubPostFailure["code"]]> = new Set([
    "write",
    "tookTheComment",
    "perComment",
  ]);

  /** What can become of one comment of a post that `stop` stopped: its outcome (none, when main
   * reported nothing for it), and where GitHub holds it after, as main's posted state says. */
  type Fate = { outcome: GitHubPostOutcome | undefined; held: PostedCommentState | null };

  function fates(stop: GitHubPostFailure): Fate[] {
    // A comment fails with any code main records for one comment: one that stops a write, and
    // one decided for that comment alone. A refusal-only code never reaches a comment's outcome.
    const failed = Object.values(EVERY_FAILURE)
      .filter((failure) => FAILS_ONE_COMMENT.has(ENDS[failure.code]))
      .map(
        (failure): Fate => ({
          outcome: { kind: "failed", failure },
          // The two failures main reports for a comment GitHub holds as submitted.
          held:
            failure.code === "submittedMeanwhile" || failure.code === "alreadySubmitted"
              ? "submitted"
              : null,
        }),
      );
    return [
      { outcome: { kind: "posted" }, held: "pending" },
      { outcome: { kind: "alreadyPending" }, held: "pending" },
      ...failed,
      { outcome: { kind: "skipped", because: stop }, held: null },
      { outcome: undefined, held: null },
    ];
  }

  /** Every sequence of `n` items drawn from `items`. */
  function sequences<T>(items: readonly T[], n: number): T[][] {
    return n === 0
      ? [[]]
      : sequences(items, n - 1).flatMap((rest) => items.map((item) => [...rest, item]));
  }

  /** The posting state after main answered a post of `asked` with `each`, stopped by `stop`. */
  function after(asked: readonly Comment[], each: readonly Fate[], stop: GitHubPostFailure) {
    const outcomes: Record<string, GitHubPostOutcome> = {};
    const comments: Record<string, { state: PostedCommentState; postable: null; url: null }> = {
      [EARLIER.id]: { state: "pending", postable: null, url: null },
    };
    asked.forEach((one, at) => {
      const fate = each[at];
      if (fate?.outcome !== undefined) {
        outcomes[one.id] = fate.outcome;
      }
      if (fate !== undefined && fate.held !== null) {
        comments[one.id] = { state: fate.held, postable: null, url: null };
      }
    });
    return afterPost(
      { ...NO_POSTING, busy: true },
      asked.map((one) => one.id),
      { ok: true, value: { outcomes, state: { comments, unverified: null }, stoppedBy: stop } },
    );
  }

  /** What the sheet says of the comments asked: how many it lists under On GitHub, and of the
   * rest, how many say the batch never reached them. */
  function sheetSays(posting: PostingState, asked: readonly Comment[]) {
    const rows = postSheet({
      comments: [...ASKED, EARLIER],
      posting,
      check: null,
      discards: NO_DISCARDS,
      conversations: null,
      canPostHere: true,
    }).rows.filter((row) => asked.includes(row.comment));
    return {
      listed: rows.length,
      onGitHub: rowsIn(rows, "onGitHub").length,
      neverTried: rowsIn(rows, "ready").filter((row) => row.lastFailure?.kind === "skipped").length,
    };
  }

  /** The numbers a line states, or null for a line that states none (the reason alone, or gh's
   * sign-in with "nothing was posted" or "the comment was not posted"). */
  function statedCounts(
    line: string,
  ): { onGitHub: number; asked: number; notPosted: number; neverTried: number } | null {
    const head = /^(\d+) of (\d+) comments? (?:is|are) on GitHub\. /u.exec(line);
    if (head === null) {
      return null;
    }
    const [notPosted, neverTried] = statedOthers(line.slice(head[0].length));
    return { onGitHub: Number(head[1]), asked: Number(head[2]), notPosted, neverTried };
  }

  /** The not posted and never tried a line states after its count, or NaN for words it should
   * not have. */
  function statedOthers(rest: string): [number, number] {
    const counted = (word: string | undefined): number =>
      word === "one" ? 1 : Number(word ?? Number.NaN);
    const not = /^The other (one|\d+) (?:is|are) not\./u.exec(rest);
    if (not !== null) {
      return [counted(not[1]), 0];
    }
    const untried = /^The other (one|\d+) (?:was|were) never tried\./u.exec(rest);
    if (untried !== null) {
      return [0, counted(untried[1])];
    }
    const both = /^(\d+) (?:is|are) not, and (\d+) (?:was|were) never tried\./u.exec(rest);
    return both === null ? [Number.NaN, Number.NaN] : [counted(both[1]), counted(both[2])];
  }

  /** Words that say none of the comments, or the one, went. */
  const NONE_WENT = /nothing was posted|was not posted|Nothing was posted|posts nothing/u;

  /** What is wrong with the line beside the sheet for one way a post ended, or null. Collected
   * and asserted once per test: an `expect` per case would make the suite take minutes. */
  function problem(
    posting: PostingState,
    asked: readonly Comment[],
    reader: GitHubReader,
  ): string | null {
    const said = stoppedLine(posting, reader);
    if (said === null) {
      return "no line";
    }
    const sheet = sheetSays(posting, asked);
    const stated = statedCounts(said);
    const wrong =
      sheet.listed !== asked.length ||
      (stated === null
        ? // No numbers: none of them is on GitHub, or all of them are.
          sheet.onGitHub !== 0 && sheet.onGitHub !== asked.length
        : stated.onGitHub !== sheet.onGitHub ||
          stated.asked !== asked.length ||
          stated.neverTried !== sheet.neverTried ||
          stated.notPosted !== asked.length - sheet.onGitHub - sheet.neverTried);
    const contradicts =
      (sheet.onGitHub > 0 && NONE_WENT.test(said)) ||
      (sheet.onGitHub === 0 && /went out/u.test(said));
    return wrong || contradicts
      ? JSON.stringify({ said, stated, sheet, reader, outcomes: posting.outcomes })
      : null;
  }

  /** How many cases across `cases` have a problem, and the first few, each case a posting state
   * and the comments it was asked for. The rest are counted, not kept: a regression fails tens of
   * thousands of cases, and a diff of all of them would not finish. */
  function problems(cases: Iterable<[PostingState, readonly Comment[]]>): {
    count: number;
    first: string[];
  } {
    const first: string[] = [];
    let count = 0;
    for (const [posting, asked] of cases) {
      for (const reader of READERS) {
        const seen = problem(posting, asked, reader);
        if (seen !== null) {
          count += 1;
          if (first.length < SHOWN_PROBLEMS) {
            first.push(seen);
          }
        }
      }
    }
    return { count, first };
  }

  const SHOWN_PROBLEMS = 3;
  const NO_PROBLEMS = { count: 0, first: [] };

  const stops = (end: (typeof ENDS)[GitHubPostFailure["code"]]): GitHubPostFailure[] =>
    Object.values(EVERY_FAILURE).filter((failure) => ENDS[failure.code] === end);

  /** Every way a post of `n` stopped by one of `stopping` can end, kept to those `keep` admits. */
  function* ended(
    n: number,
    stopping: readonly GitHubPostFailure[],
    keep: (each: readonly Fate[], stop: GitHubPostFailure) => boolean = () => true,
  ): Generator<[PostingState, readonly Comment[]]> {
    const asked = ASKED.slice(0, n);
    for (const stop of stopping) {
      for (const each of sequences(fates(stop), n)) {
        if (keep(each, stop)) {
          yield [after(asked, each, stop), asked];
        }
      }
    }
  }

  // Three comments over every fate and every stopping code are some two hundred thousand lines
  // read beside a sheet: about two seconds alone, more beside the rest of the suite.
  const ENUMERATION_MS = 30_000;

  it.each([1, 2, 3])(
    "holds for a post of %i stopped at a write",
    (n) => {
      expect(problems(ended(n, stops("write")))).toEqual(NO_PROBLEMS);
    },
    ENUMERATION_MS,
  );

  it.each([1, 2, 3])(
    "holds for a post of %i stopped where GitHub took the comment into a review submitted meanwhile",
    (n) => {
      // Main stops there, so one comment of the post is that one.
      const tookIt = (each: readonly Fate[], stop: GitHubPostFailure): boolean =>
        each.some(
          (fate) => fate.outcome?.kind === "failed" && fate.outcome.failure.code === stop.code,
        );
      expect(problems(ended(n, stops("tookTheComment"), tookIt))).toEqual(NO_PROBLEMS);
    },
  );

  it.each([1, 2, 3])("holds for a post of %i refused before any write", (n) => {
    const asked = ASKED.slice(0, n);
    // The window asks only for comments GitHub does not hold (`postable`); the one from an
    // earlier post stays on GitHub, and is not counted.
    const before: PostingState = {
      ...NO_POSTING,
      busy: true,
      posted: {
        comments: { [EARLIER.id]: { state: "pending", postable: null, url: null } },
        unverified: null,
      },
    };
    const refused = [...stops("write"), ...stops("refusal")].map(
      (stop): [PostingState, readonly Comment[]] => [
        afterPost(
          before,
          asked.map((one) => one.id),
          { ok: false, failure: stop },
        ),
        asked,
      ],
    );
    expect(problems(refused)).toEqual(NO_PROBLEMS);
  });

  it("says nothing as stopped while the post waits on a moved head", () => {
    for (const stop of stops("question")) {
      const posting = afterPost({ ...NO_POSTING, busy: true }, [ASKED[0]?.id ?? ""], {
        ok: false,
        failure: stop,
      });
      expect(stoppedLine(posting, READERS[0] ?? GH)).toBeNull();
    }
  });
});

describe("submitting the review from the sheet", () => {
  const sending: PostingState = {
    ...NO_POSTING,
    busy: true,
    submission: { phase: "sending", submitAs: "approve" },
  };
  const choice = { submitAs: "approve" as const, summary: "" };

  it("says what goes with the review, and refuses a comment with nothing in it", () => {
    const panel = (
      posting: number,
      pending: number,
      submitAs: ReviewSubmission = "approve",
      summary = "",
    ) => submitPanel({ choice: { submitAs, summary }, posting, pending, ownPullRequest: false });
    expect(panel(3, 2).whatGoes).toBe(
      "Posts 3 comments, then submits them with the 2 already pending on GitHub.",
    );
    expect(panel(1, 0).whatGoes).toBe("Posts 1 comment and submits it with your review.");
    expect(panel(0, 1).whatGoes).toBe("Submits the comment pending on GitHub.");
    expect(panel(0, 0, "approve").blocked).toBeNull();
    expect(panel(0, 0, "comment").blocked).toBe("nothingToSubmit");
    expect(panel(0, 0, "requestChanges", "Please split this.").blocked).toBeNull();
  });

  it("refuses approving or requesting changes on the reader's own pull request", () => {
    const own = (submitAs: "comment" | "approve" | "requestChanges") =>
      submitPanel({
        choice: { submitAs, summary: "" },
        posting: 1,
        pending: 0,
        ownPullRequest: true,
      }).blocked;
    expect([own("comment"), own("approve"), own("requestChanges")]).toEqual([
      null,
      "ownPullRequest",
      "ownPullRequest",
    ]);
  });

  it("marks the review submitted and counts the comments that went with it", () => {
    const next = afterSubmit(sending, [A.id], choice, {
      ok: true,
      value: {
        post: {
          outcomes: { [A.id]: { kind: "posted" } },
          state: {
            comments: { [A.id]: { state: "submitted", postable: null, url: null } },
            unverified: null,
          },
          stoppedBy: null,
        },
        notSubmitted: null,
      },
    });
    expect(next.busy).toBe(false);
    expect(next.submission).toEqual({ phase: "submitted", submitAs: "approve", comments: 1 });
    expect(submittedSentence("approve", 1)).toBe("You approved the pull request, with 1 comment.");
  });

  it("holds a moved head as the question, remembering it was a submit", () => {
    const next = afterSubmit(sending, [A.id], choice, {
      ok: false,
      failure: { code: "headMoved", head: "b".repeat(40) },
    });
    expect(next.headMoved).toEqual({ head: "b".repeat(40), ids: [A.id], submit: choice });
    expect(next.submission).toBeNull();
  });

  it("says a post that stopped partway kept the review from going", () => {
    const next = afterSubmit(sending, [A.id], choice, {
      ok: true,
      value: {
        post: {
          outcomes: { [A.id]: { kind: "failed", failure: { code: "network" } } },
          state: { comments: {}, unverified: null },
          stoppedBy: { code: "network" },
        },
        notSubmitted: { code: "network" },
      },
    });
    expect(next.stopped?.failure).toEqual({ code: "network" });
    expect(next.submission).toEqual({
      phase: "failed",
      submitAs: "approve",
      failure: { code: "notAllPosted" },
    });
  });
});
