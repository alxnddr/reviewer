import type { StateCreator } from "zustand";
import type {
  GitHubPostFailure,
  GitHubPostResponse,
  GitHubStatus,
} from "../../../../shared/github-posting";
import type { SessionId } from "../../../../shared/session";
import { hasPostable } from "../../../../shared/postable-comment";
import type { GitHubReader } from "../../lib/github-connection";
import {
  afterPost,
  afterSubmit,
  canPost,
  postRequestComments,
  withoutCredentialFailures,
  type PostingState,
  type SubmitChoice,
} from "../../lib/github-posting";
import { checkGitHubDiff } from "./effects";
import { setSlice, withSlice, type Getter, type Setter } from "./slice";
import type { ReviewState } from "./state";

// Comments leaving for the pull request as pending review comments (Layer C): the post (one
// card's, one row's of the Post to GitHub sheet, or the sheet's batch), the "it moved, post
// anyway?" question, removing a draft, and the posted states main reports. Every decision is `lib/github-posting.ts`'s; this is the bridge calls
// and the staleness guards around them. Main does the posting itself and builds every body from
// the session it holds (`main/github/posting.ts`).
//
// **What the reader sees is what is posted.** An edit to a postable reaches main through the
// debounced write-back, half a second behind. So a post first sends any write-back still
// pending for the session (`flushSessionWriteBack` — the IPC is ordered, so main applies the
// edit before it reads the post), and the post carries a digest of the text on screen, which
// main checks against the text it holds before posting a word.

export type PostingSlice = {
  /** Post these comments to the review's pull request as pending review comments, asked as
   * `askedAs` by the status the caller holds (`PostingState.askedAs`). With `acceptHead`, the
   * reader has agreed to post over that pull request head. */
  postComments: (
    commentIds: readonly string[],
    askedAs: GitHubReader,
    options?: { acceptHead?: string; sessionId?: SessionId },
  ) => Promise<void>;
  /** Post these comments, then submit the reader's pending review as they chose — the submit
   * panel's Submit, and nothing else. */
  submitReview: (
    commentIds: readonly string[],
    choice: SubmitChoice,
    askedAs: GitHubReader,
    options?: { acceptHead?: string; sessionId?: SessionId },
  ) => Promise<void>;
  /** Forget the last submit's outcome, as the submit panel opens again. */
  clearSubmission: (sessionId: SessionId) => void;
  /** "Post anyway": the question `headMoved` raised, answered yes — the same comments, posted
   * over the head the reader was shown, asked as the post that raised it was, and submitted
   * when it was a submit. */
  confirmHeadMoved: (sessionId?: SessionId) => Promise<void>;
  /** The same question answered no: nothing is posted. */
  dismissHeadMoved: (sessionId?: SessionId) => void;
  /** Remove one pending draft from the reader's pending review on GitHub, asked as `askedAs`. */
  removePendingComment: (
    commentId: string,
    askedAs: GitHubReader,
    sessionId?: SessionId,
  ) => Promise<void>;
  /** Ask main where the comments stand on GitHub. Main re-checks only when it has a record and a
   * credential to ask with (a token or the reader's `gh`) — one request per call — and answers the
   * record alone otherwise. Answers why GitHub could not be asked, or null. */
  refreshPosted: (sessionId: SessionId) => Promise<GitHubPostFailure | null>;
  /** The reader's Refresh, this store's half: where the comments stand, and the check against
   * GitHub's diff with the pull request's head read now. Answers `refreshPosted`'s failure. */
  recheckGitHub: (sessionId: SessionId) => Promise<GitHubPostFailure | null>;
  /** A token was just added for `owner` (null: a classic one, every owner): ask again, with it,
   * about every open review of a pull request it covers — B4's check, which a private repository
   * answered "not found" to without one, and where its comments stand. Without this the token
   * would only reach those sessions at the next launch, by when it is gone. */
  recheckWithToken: (owner: string | null) => Promise<void>;
  /** A new credential arrived — gh signed in anew, or a token added — and `status` is main's
   * answer since: for every open review of a pull request it can post to, forget the failures
   * that were about the old credential (`withoutCredentialFailures`), so the rail and the cards
   * stop telling the reader to fix what they fixed. */
  dropCredentialFailures: (status: GitHubStatus) => void;
};

/** Write the session's posting state, if the slice is still there. */
function setPosting(
  set: Setter,
  get: Getter,
  sessionId: SessionId,
  next: (current: PostingState) => PostingState,
): void {
  const slice = get().sessions[sessionId];
  if (slice !== undefined) {
    setSlice(set, get, sessionId, { posting: next(slice.posting) });
  }
}

export const createPostingSlice: StateCreator<ReviewState, [], [], PostingSlice> = (set, get) => ({
  postComments: async (commentIds, askedAs, options = {}) => {
    const bridge = window.reviewer;
    const target = withSlice(get, options.sessionId, (slice, id) => ({ slice, id }));
    if (!bridge || target === undefined || target.slice.posting.busy) {
      return;
    }
    const { id: sessionId } = target;
    // Any edit still on its way to main goes first (see the header).
    get().flushSessionWriteBack(sessionId);
    const slice = get().sessions[sessionId];
    if (slice === undefined) {
      return;
    }
    const comments = commentIds.flatMap((commentId) => {
      const comment = slice.comments.find((candidate) => candidate.id === commentId);
      return comment !== undefined && hasPostable(comment) ? [comment] : [];
    });
    if (comments.length === 0) {
      return;
    }
    const ids = comments.map((comment) => comment.id);
    setPosting(set, get, sessionId, (current) => ({
      ...current,
      busy: true,
      stopped: null,
      askedAs,
    }));
    let response: GitHubPostResponse;
    try {
      response = await bridge.postGitHubComments({
        sessionId,
        comments: postRequestComments(comments),
        ...(options.acceptHead === undefined ? {} : { acceptHead: options.acceptHead }),
      });
    } catch (error) {
      console.error("Posting to GitHub failed:", error);
      response = { ok: false, failure: { code: "unexpected" } };
    }
    setPosting(set, get, sessionId, (current) => afterPost(current, ids, response));
  },

  submitReview: async (commentIds, choice, askedAs, options = {}) => {
    const bridge = window.reviewer;
    const target = withSlice(get, options.sessionId, (slice, id) => ({ slice, id }));
    if (!bridge || target === undefined || target.slice.posting.busy) {
      return;
    }
    const { id: sessionId } = target;
    get().flushSessionWriteBack(sessionId);
    const slice = get().sessions[sessionId];
    if (slice === undefined) {
      return;
    }
    const comments = commentIds.flatMap((commentId) => {
      const comment = slice.comments.find((candidate) => candidate.id === commentId);
      return comment !== undefined && hasPostable(comment) ? [comment] : [];
    });
    const ids = comments.map((comment) => comment.id);
    setPosting(set, get, sessionId, (current) => ({
      ...current,
      busy: true,
      stopped: null,
      askedAs,
      submission: { phase: "sending", submitAs: choice.submitAs },
    }));
    let response: Awaited<ReturnType<typeof bridge.submitGitHubReview>>;
    try {
      response = await bridge.submitGitHubReview({
        sessionId,
        comments: postRequestComments(comments),
        submitAs: choice.submitAs,
        summary: choice.summary,
        ...(options.acceptHead === undefined ? {} : { acceptHead: options.acceptHead }),
      });
    } catch (error) {
      console.error("Submitting the review failed:", error);
      response = { ok: false, failure: { code: "unexpected" } };
    }
    setPosting(set, get, sessionId, (current) => afterSubmit(current, ids, choice, response));
  },

  clearSubmission: (sessionId) => {
    const slice = get().sessions[sessionId];
    if (slice !== undefined && slice.posting.submission !== null && !slice.posting.busy) {
      setPosting(set, get, sessionId, (current) => ({ ...current, submission: null }));
    }
  },

  confirmHeadMoved: async (sessionId) => {
    const target = withSlice(get, sessionId, (slice, id) => ({
      question: slice.posting.headMoved,
      askedAs: slice.posting.askedAs,
      id,
    }));
    if (target === undefined || target.question === null || target.askedAs === null) {
      return;
    }
    const { question, askedAs, id } = target;
    setPosting(set, get, id, (current) => ({ ...current, headMoved: null }));
    const options = { acceptHead: question.head, sessionId: id };
    await (question.submit === null
      ? get().postComments(question.ids, askedAs, options)
      : get().submitReview(question.ids, question.submit, askedAs, options));
  },

  dismissHeadMoved: (sessionId) => {
    withSlice(get, sessionId, (slice, id) => {
      if (slice.posting.headMoved !== null) {
        setPosting(set, get, id, (current) => ({ ...current, headMoved: null }));
      }
    });
  },

  removePendingComment: async (commentId, askedAs, sessionId) => {
    const bridge = window.reviewer;
    const target = withSlice(get, sessionId, (slice, id) => ({ slice, id }));
    if (!bridge || target === undefined || target.slice.posting.busy) {
      return;
    }
    const { id } = target;
    setPosting(set, get, id, (current) => ({ ...current, busy: true, stopped: null, askedAs }));
    let response: Awaited<ReturnType<typeof bridge.deleteGitHubPendingComment>>;
    try {
      response = await bridge.deleteGitHubPendingComment({ sessionId: id, commentId });
    } catch (error) {
      console.error("Removing a pending comment failed:", error);
      response = { ok: false, failure: { code: "unexpected" } };
    }
    setPosting(set, get, id, (current) => {
      const outcomes = { ...current.outcomes };
      delete outcomes[commentId];
      return response.ok
        ? { ...current, busy: false, posted: response.value, outcomes }
        : {
            ...current,
            busy: false,
            outcomes: { ...outcomes, [commentId]: { kind: "failed", failure: response.failure } },
          };
    });
    if (!response.ok && response.failure.code === "notPending") {
      // Main found it submitted or gone on GitHub and updated its record; show that.
      await get().refreshPosted(id);
    }
  },

  recheckWithToken: async (owner) => {
    const covered = Object.values(get().sessions).filter((slice) => {
      const pr = slice.reviewOrigin?.pr ?? null;
      return (
        !slice.needsDerive &&
        pr !== null &&
        (owner === null || pr.owner.toLowerCase() === owner.toLowerCase())
      );
    });
    await Promise.all(
      covered.flatMap((slice) => [
        checkGitHubDiff(set, get, slice.id),
        get().refreshPosted(slice.id),
      ]),
    );
  },

  dropCredentialFailures: (status) => {
    for (const slice of Object.values(get().sessions)) {
      const pr = slice.reviewOrigin?.pr ?? null;
      if (pr !== null && canPost(status, pr)) {
        const next = withoutCredentialFailures(slice.posting);
        if (next !== slice.posting) {
          setSlice(set, get, slice.id, { posting: next });
        }
      }
    }
  },

  refreshPosted: async (sessionId) => {
    const bridge = window.reviewer;
    const slice = get().sessions[sessionId];
    if (!bridge || slice === undefined || slice.reviewOrigin?.pr == null) {
      return null;
    }
    const origin = slice.reviewOrigin;
    let response: Awaited<ReturnType<typeof bridge.getGitHubPosted>>;
    try {
      response = await bridge.getGitHubPosted({ sessionId });
    } catch (error) {
      console.error("Reading what was posted to GitHub failed:", error);
      response = { ok: false, failure: { code: "unexpected" } };
    }
    const current = get().sessions[sessionId];
    // A re-seated session carries a new origin and asks for itself.
    if (current === undefined || current.reviewOrigin !== origin) {
      return null;
    }
    // A failed ask keeps the states already on screen — they are still the last word — and says
    // they were not checked just now, rather than presenting them as fact.
    setPosting(set, get, sessionId, (posting) => ({
      ...posting,
      posted: response.ok
        ? response.value
        : { comments: posting.posted?.comments ?? {}, unverified: response.failure },
    }));
    return response.ok ? response.value.unverified : response.failure;
  },

  recheckGitHub: async (sessionId) => {
    const [posted] = await Promise.all([
      get().refreshPosted(sessionId),
      checkGitHubDiff(set, get, sessionId, { fresh: true }),
    ]);
    return posted;
  },
});
