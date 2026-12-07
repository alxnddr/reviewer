import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  postableDigest,
  type GitHubPostFailure,
  type GitHubPostOutcome,
  type GitHubStatus,
} from "../../../shared/github-posting";
import { NO_RESOLUTIONS, withResolution } from "../../../shared/comment-resolution";
import { POST_BATCH_MAX } from "../../../shared/github-posting";
import type { Comment } from "../../../shared/review";
import { githubPostFailureMessage, postStoppedMessage } from "./github-failure-message";
import type { GitHubCheckState } from "./github-links";
import {
  afterPost,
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
  tokenCoverage,
  tokenExpiryLabel,
  tokenFormOffered,
  unverifiedReason,
  withoutCredentialFailures,
  type PostingState,
  type PostSheet,
  type PostSheetInput,
} from "./github-posting";

// What the screen offers for posting: the token that covers a pull request, which comments Post
// all sends, what a post's answer does to the state. Main decides again; these decide what is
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

function status(tokens: GitHubStatus["tokens"]): GitHubStatus {
  return { tokens, gh: { kind: "missing" }, exposedBy: [] };
}

/** Who a post was made as, where the words do not depend on it. */
const TOKEN = { kind: "token" } as const;

describe("canPost", () => {
  const fine = { kind: "fineGrained" as const, login: "me", owner: "acme", expiresAt: null };
  const classic = { kind: "classic" as const, login: "me", owner: null, expiresAt: null };

  it("is the owner's token, case aside, or a classic one", () => {
    expect(canPost(null, PR)).toBe(false);
    expect(canPost(status([]), PR)).toBe(false);
    expect(canPost(status([fine]), PR)).toBe(true);
    expect(canPost(status([{ ...fine, owner: "other" }]), PR)).toBe(false);
    expect(canPost(status([classic]), PR)).toBe(true);
    expect(canPost(status([classic]), null)).toBe(false);
  });

  it("is a signed-in gh for any owner, and nothing else gh can be", () => {
    const withGh = (gh: GitHubStatus["gh"]): GitHubStatus => ({ ...status([]), gh });
    expect(canPost(withGh({ kind: "ready", login: "me" }), PR)).toBe(true);
    for (const gh of [
      { kind: "off" },
      { kind: "missing" },
      { kind: "tooOld" },
      { kind: "signedOut", why: "none" },
    ] satisfies GitHubStatus["gh"][]) {
      expect(canPost(withGh(gh), PR)).toBe(false);
    }
  });

  it("is never, on a run main refuses posting for", () => {
    const exposed: GitHubStatus = {
      tokens: [fine],
      gh: { kind: "ready", login: "me" },
      exposedBy: ["remote-debugging-port"],
    };
    expect(canPost(exposed, PR)).toBe(false);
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
      resolutions: NO_RESOLUTIONS,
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
    const sheet = sheetOf({ resolutions: withResolution(NO_RESOLUTIONS, TWO, "skipped") });
    expect(sheet.batch).toEqual(rowsIn(sheet.rows, "ready").map((row) => row.comment));
    expect(postAllBatch(sheet.rows)).toEqual(sheet.batch);
  });

  it("holds back what the reader marked skipped or disagree, and keeps addressed ready", () => {
    let marks = withResolution(NO_RESOLUTIONS, ONE, "skipped");
    marks = withResolution(marks, TWO, "disagree");
    marks = withResolution(marks, THREE, "addressed");
    const sheet = sheetOf({ resolutions: marks });
    expect(rowsIn(sheet.rows, "heldBack").map((row) => [row.mark, row.comment.id])).toEqual([
      ["skipped", ONE.id],
      ["disagree", TWO.id],
    ]);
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

  it("includes a held-back comment again once its mark is cleared, and only it", () => {
    const held = withResolution(NO_RESOLUTIONS, THREE, "skipped");
    const posting = postedAs([ONE.id, TWO.id, FOUR.id]);
    expect(sheetOf({ resolutions: held, posting }).batch).toEqual([]);
    const included = withResolution(held, THREE, null);
    expect(sheetOf({ resolutions: included, posting }).batch).toEqual([THREE]);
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
    expect(next.headMoved).toEqual({ head: "b".repeat(40), ids: [A.id] });
    expect(next.outcomes).toEqual({});
  });
});

describe("failures about the credential", () => {
  /** One failure of every code; a new code is a compile error here until it is listed. */
  const EVERY_FAILURE: { [Code in GitHubPostFailure["code"]]: GitHubPostFailure & { code: Code } } =
    {
      rateLimited: { code: "rateLimited", resetAt: 0, scope: "token" },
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
      tokenExpired: { code: "tokenExpired" },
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
    };

  it("are the ones whose sentence sends the reader to their connection, or names who could not see", () => {
    const about = Object.values(EVERY_FAILURE)
      .filter((failure) => credentialFailure(failure))
      .map((failure) => failure.code);
    expect(about).toEqual(["notFound", "unauthorized", "forbidden", "noToken", "tokenExpired"]);
  });

  it("leave the rail and the cards once a new credential can post, and nothing else does", () => {
    const refused: PostingState = {
      ...NO_POSTING,
      stopped: { failure: { code: "unauthorized" }, asked: 4, posted: 1, failed: 2, unreached: 1 },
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
      stopped: { failure: { code: "network" }, asked: 1, posted: 0, failed: 1, unreached: 0 },
      outcomes: { [A.id]: { kind: "failed", failure: { code: "network" } } },
    };
    expect(withoutCredentialFailures(unreachable)).toBe(unreachable);
  });
});

describe("describing a token", () => {
  it("says whose repositories, claiming nothing narrower", () => {
    expect(tokenCoverage({ owner: null })).toBe("Any public repository");
    expect(tokenCoverage({ owner: "acme" })).toBe("acme");
  });

  it("says when GitHub reported no expiry, and when one has passed", () => {
    const now = Date.UTC(2026, 9, 3);
    expect(tokenExpiryLabel(null, now)).toBe("No expiry reported");
    expect(tokenExpiryLabel("2026-01-01T00:00:00.000Z", now)).toMatch(/^Expired /u);
    expect(tokenExpiryLabel("2027-01-01T00:00:00.000Z", now)).toMatch(/^Expires /u);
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

  /** A post of `ids` whose answer is `outcomes`, stopped by `failure`. */
  function stoppedPost(
    ids: readonly string[],
    outcomes: Record<string, GitHubPostOutcome>,
    failure: GitHubPostFailure = RATE_LIMITED,
  ): PostingState {
    return afterPost({ ...NO_POSTING, busy: true }, ids, {
      ok: true,
      value: { outcomes, state: { comments: {}, unverified: null }, stoppedBy: failure },
    });
  }

  const C = comment("eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee");
  const D = comment("ffffffff-ffff-4fff-8fff-ffffffffffff");
  const SIGN_IN_LOST: GitHubPostFailure = { code: "unauthorized" };
  const GH_READER = { kind: "gh", login: "octocat" } as const;
  const SIGN_IN_WAY_OUT = "Run gh auth login in Terminal, then Check again in Settings ▸ GitHub.";

  it("(C8) keeps what stopped a batch at its first write, says nothing went, and notes the cards it did not reach", () => {
    const next = stoppedPost([A.id, B.id], {
      [A.id]: { kind: "failed", failure: RATE_LIMITED },
      [B.id]: { kind: "skipped", because: RATE_LIMITED },
    });
    expect(next.stopped).toEqual({
      failure: RATE_LIMITED,
      asked: 2,
      posted: 0,
      failed: 1,
      unreached: 1,
    });
    // Nothing went, so the rail says what a post refused before it began says.
    expect(next.stopped && postStoppedMessage(next.stopped, TOKEN)).toBe(
      githubPostFailureMessage(RATE_LIMITED, TOKEN),
    );
    expect(cardNote(next, B.id)).toEqual({ kind: "skipped", because: RATE_LIMITED });
    expect(cardNoteText(cardNote(next, B.id), false, TOKEN)?.hint).toBe(
      `The batch stopped before this comment. ${githubPostFailureMessage(RATE_LIMITED, TOKEN)}`,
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
      SIGN_IN_LOST,
    );
    expect(next.stopped && postStoppedMessage(next.stopped, GH_READER)).toBe(
      `gh's sign-in stopped working, so nothing was posted. ${SIGN_IN_WAY_OUT}`,
    );
  });

  it("(C8) says how many went and that the other was not when gh's sign-in stopped a batch at its last write", () => {
    const next = stoppedPost(
      [A.id, B.id, C.id],
      {
        [A.id]: { kind: "posted" },
        [B.id]: { kind: "posted" },
        [C.id]: { kind: "failed", failure: SIGN_IN_LOST },
      },
      SIGN_IN_LOST,
    );
    expect(next.stopped).toEqual({
      failure: SIGN_IN_LOST,
      asked: 3,
      posted: 2,
      failed: 1,
      unreached: 0,
    });
    expect(next.stopped && postStoppedMessage(next.stopped, GH_READER)).toBe(
      `Posted 2 of 3 comments. The other one was not. gh's sign-in stopped working. ${SIGN_IN_WAY_OUT}`,
    );
  });

  it("(C8) says how many went and how many were never tried when a batch stopped partway", () => {
    const next = stoppedPost([A.id, B.id, C.id, D.id], {
      [A.id]: { kind: "posted" },
      [B.id]: { kind: "failed", failure: RATE_LIMITED },
      [C.id]: { kind: "skipped", because: RATE_LIMITED },
      [D.id]: { kind: "skipped", because: RATE_LIMITED },
    });
    expect(next.stopped && postStoppedMessage(next.stopped, TOKEN)).toBe(
      `Posted 1 of 4 comments, then stopped, so 2 were never tried. ${githubPostFailureMessage(RATE_LIMITED, TOKEN)}`,
    );
    // The cards it did not reach say so, in the words the line uses.
    expect(cardNoteText(cardNote(next, C.id), false, TOKEN)?.hint).toBe(
      `The batch stopped before this comment. ${githubPostFailureMessage(RATE_LIMITED, TOKEN)}`,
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
      SIGN_IN_LOST,
    );
    for (const next of [refusedBeforeWriting, refusedAtTheWrite]) {
      expect(next.stopped && postStoppedMessage(next.stopped, GH_READER)).toBe(
        `gh's sign-in stopped working, so the comment was not posted. ${SIGN_IN_WAY_OUT}`,
      );
    }
  });

  it("(C8) counts only the comments the post was asked about", () => {
    const next = stoppedPost([B.id], {
      [B.id]: { kind: "failed", failure: RATE_LIMITED },
    });
    // An outcome kept from an earlier post is not this post's.
    const withEarlier = afterPost(
      { ...NO_POSTING, outcomes: { [A.id]: { kind: "posted" } } },
      [B.id],
      {
        ok: true,
        value: {
          outcomes: { [B.id]: { kind: "failed", failure: RATE_LIMITED } },
          state: { comments: {}, unverified: null },
          stoppedBy: RATE_LIMITED,
        },
      },
    );
    expect(withEarlier.stopped).toEqual(next.stopped);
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
    expect(cardNoteText(note, true, TOKEN)).toBeNull();
    expect(cardNoteText(note, false, TOKEN)?.label).toBe("Not in GitHub's diff");
  });
});

describe("the token field", () => {
  it("is offered only once main has said the run is not exposed", () => {
    expect(tokenFormOffered(null)).toBe(false);
    expect(
      tokenFormOffered({
        tokens: [],
        gh: { kind: "missing" },
        exposedBy: ["remote-debugging-port"],
      }),
    ).toBe(false);
    expect(tokenFormOffered({ tokens: [], gh: { kind: "missing" }, exposedBy: [] })).toBe(true);
  });

  it("is drawn only inside that guard — held against the source, which has no DOM here", () => {
    const source = readFileSync(
      join(__dirname, "..", "components", "settings", "GitHubTokens.tsx"),
      "utf8",
    );
    expect(source).toMatch(/const offered = tokenFormOffered\(status\);/u);
    expect(source.match(/<form\b/gu)).toHaveLength(1);
    expect(source.match(/type="password"/gu)).toHaveLength(1);
    expect(source).toMatch(/\{offered && \(\s*<form\b/u);
  });
});
