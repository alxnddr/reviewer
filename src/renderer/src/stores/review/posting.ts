import type { StateCreator } from "zustand";
import type { GitHubPostFailure, GitHubStatus } from "../../../../shared/github-posting";
import type { Comment } from "../../../../shared/review";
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
import { orFallback } from "../ipc-guard";

export type PostingSlice = {
  postComments: (
    commentIds: readonly string[],
    askedAs: GitHubReader,
    options?: { acceptHead?: string; sessionId?: SessionId },
  ) => Promise<void>;
  submitReview: (
    commentIds: readonly string[],
    choice: SubmitChoice,
    askedAs: GitHubReader,
    options?: { acceptHead?: string; sessionId?: SessionId },
  ) => Promise<void>;
  clearSubmission: (sessionId: SessionId) => void;
  confirmHeadMoved: (sessionId?: SessionId) => Promise<void>;
  dismissHeadMoved: (sessionId?: SessionId) => void;
  removePendingComment: (
    commentId: string,
    askedAs: GitHubReader,
    sessionId?: SessionId,
  ) => Promise<void>;
  refreshPosted: (sessionId: SessionId) => Promise<GitHubPostFailure | null>;
  recheckGitHub: (sessionId: SessionId) => Promise<GitHubPostFailure | null>;
  recheckPullRequests: () => Promise<void>;
  dropCredentialFailures: (status: GitHubStatus) => void;
};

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

type PostTarget = { sessionId: SessionId; comments: Comment[]; ids: string[] };

function postTarget(
  get: Getter,
  sessionId: SessionId | undefined,
  commentIds: readonly string[],
): PostTarget | undefined {
  const target = withSlice(get, sessionId, (slice, id) => ({ slice, id }));
  if (target === undefined || target.slice.posting.busy) {
    return undefined;
  }
  // Flush first: IPC is ordered, so main applies the reader's last edit before it reads the post.
  get().flushSessionWriteBack(target.id);
  const slice = get().sessions[target.id];
  if (slice === undefined) {
    return undefined;
  }
  const comments = commentIds.flatMap((commentId) => {
    const comment = slice.comments.find((candidate) => candidate.id === commentId);
    return comment !== undefined && hasPostable(comment) ? [comment] : [];
  });
  return { sessionId: target.id, comments, ids: comments.map((comment) => comment.id) };
}

const UNEXPECTED = { ok: false, failure: { code: "unexpected" } } as const;

export const createPostingSlice: StateCreator<ReviewState, [], [], PostingSlice> = (set, get) => ({
  postComments: async (commentIds, askedAs, options = {}) => {
    const bridge = window.reviewer;
    const target = bridge ? postTarget(get, options.sessionId, commentIds) : undefined;
    if (!bridge || target === undefined || target.comments.length === 0) {
      return;
    }
    const { sessionId, comments, ids } = target;
    setPosting(set, get, sessionId, (current) => ({
      ...current,
      busy: true,
      stopped: null,
      askedAs,
    }));
    const response = await orFallback(
      "Posting to GitHub failed:",
      () =>
        bridge.postGitHubComments({
          sessionId,
          comments: postRequestComments(comments),
          ...(options.acceptHead === undefined ? {} : { acceptHead: options.acceptHead }),
        }),
      UNEXPECTED,
    );
    setPosting(set, get, sessionId, (current) => afterPost(current, ids, response));
  },

  submitReview: async (commentIds, choice, askedAs, options = {}) => {
    const bridge = window.reviewer;
    const target = bridge ? postTarget(get, options.sessionId, commentIds) : undefined;
    if (!bridge || target === undefined) {
      return;
    }
    const { sessionId, comments, ids } = target;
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
    const response = await orFallback(
      "Removing a pending comment failed:",
      () => bridge.deleteGitHubPendingComment({ sessionId: id, commentId }),
      UNEXPECTED,
    );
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
      await get().refreshPosted(id);
    }
  },

  recheckPullRequests: async () => {
    const covered = Object.values(get().sessions).filter(
      (slice) => !slice.needsDerive && slice.reviewOrigin?.pr != null,
    );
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
    const response = await orFallback(
      "Reading what was posted to GitHub failed:",
      () => bridge.getGitHubPosted({ sessionId }),
      UNEXPECTED,
    );
    const current = get().sessions[sessionId];
    if (current === undefined || current.reviewOrigin !== origin) {
      return null;
    }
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
