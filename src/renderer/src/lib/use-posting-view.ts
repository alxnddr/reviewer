import { useMemo } from "react";
import { NO_DISCARDS } from "../../../shared/comment-discard";
import {
  connectedLogin,
  type GitHubPostFailure,
  type GitHubStatus,
} from "../../../shared/github-posting";
import { type PullRequest } from "../../../shared/pull-request";
import type { Comment } from "../../../shared/review";
import type { SessionId } from "../../../shared/session";
import {
  blockedSaysMore,
  postingBlocked,
  postingBlockedSentence,
  readerFor,
  type GitHubReader,
} from "@/lib/github-connection";
import { githubPostFailureMessage } from "@/lib/github-failure-message";
import { canPost, unverifiedReason, type PostingState } from "@/lib/github-posting";
import {
  postSheet,
  type ConversationsOnGitHub,
  type PostSheet as PostSheetModel,
} from "@/lib/github-post-sheet";
import { useGitHubStore } from "@/stores/github";
import { usePostSheetStore } from "@/stores/post-sheet";
import { factsKey, usePullRequestFactsStore } from "@/stores/pull-request-facts";
import { selectActiveSlice, useReviewStore } from "@/stores/review";

const EMPTY_COMMENTS: Comment[] = [];

export type PostingView = {
  sessionId: SessionId;
  pr: PullRequest;
  posting: PostingState;
  sheet: PostSheetModel;
  status: GitHubStatus | null;
  canPostHere: boolean;
  reader: GitHubReader;
  ownPullRequest: boolean;
};

export function usePostingView(): PostingView | null {
  const sessionId = useReviewStore((state) => state.activeSessionId);
  const pr = useReviewStore((state) => selectActiveSlice(state)?.reviewOrigin?.pr ?? null);
  const reviewedHead = useReviewStore(
    (state) => selectActiveSlice(state)?.reviewOrigin?.reviewedHead ?? null,
  );
  const recorded = useReviewStore((state) => selectActiveSlice(state)?.reviewPath != null);
  const comments = useReviewStore((state) => selectActiveSlice(state)?.comments ?? EMPTY_COMMENTS);
  const posting = useReviewStore((state) => selectActiveSlice(state)?.posting ?? null);
  const check = useReviewStore((state) => selectActiveSlice(state)?.githubCheck ?? null);
  const discards = useReviewStore((state) => selectActiveSlice(state)?.discards ?? NO_DISCARDS);
  const status = useGitHubStore((state) => state.status);
  const activity = usePullRequestFactsStore((state) =>
    pr === null ? null : (state.facts[factsKey(pr)]?.activity ?? null),
  );
  const author = usePullRequestFactsStore((state) => {
    const info = pr === null ? null : (state.facts[factsKey(pr)]?.info ?? null);
    return info?.phase === "loaded" ? info.value.author : null;
  });
  const me = connectedLogin(status);
  const canPostHere = canPost(status, pr) && recorded;

  const conversations = useMemo((): ConversationsOnGitHub | null => {
    if (pr === null || activity?.phase !== "loaded") {
      return null;
    }
    return {
      threads: activity.value.threads ?? [],
      head: activity.value.head,
      reviewedHead,
      me: connectedLogin(status),
    };
  }, [activity, pr, reviewedHead, status]);

  const sheet = useMemo(
    () =>
      posting === null
        ? null
        : postSheet({ comments, posting, check, discards, conversations, canPostHere }),
    [comments, posting, check, discards, conversations, canPostHere],
  );

  if (sessionId === null || pr === null || posting === null || sheet === null) {
    return null;
  }
  return {
    sessionId,
    pr,
    posting,
    sheet,
    status,
    canPostHere,
    reader: readerFor(status),
    ownPullRequest: author !== null && me !== null && author.toLowerCase() === me.toLowerCase(),
  };
}

export function useOpenSubmitPanel(): (sessionId: SessionId) => void {
  const open = usePostSheetStore((state) => state.open);
  const dropDraft = usePostSheetStore((state) => state.dropDraft);
  const clearSubmission = useReviewStore((state) => state.clearSubmission);
  return (sessionId) => {
    // A submit made while the sheet was closed spent its draft; keeping it would offer to publish a second review.
    if (useReviewStore.getState().sessions[sessionId]?.posting.submission?.phase === "submitted") {
      dropDraft(sessionId);
    }
    clearSubmission(sessionId);
    open(sessionId, "submit");
  };
}

export function blockedReason(view: PostingView): string | null {
  const { posting, sheet, status, pr } = view;
  const anythingToPost = sheet.readyCount > 0;
  const blocked = postingBlocked(status, pr, anythingToPost);
  if (blocked !== null) {
    return blockedSaysMore(blocked, posting.stopped?.failure ?? null)
      ? postingBlockedSentence(blocked)
      : null;
  }
  if (anythingToPost && !view.canPostHere && canPost(status, pr)) {
    const noRecord: GitHubPostFailure = { code: "noRecord" };
    return githubPostFailureMessage(noRecord, view.reader);
  }
  return null;
}

export function postingStatusShown(view: PostingView): boolean {
  return (
    view.posting.busy ||
    view.posting.stopped !== null ||
    unverifiedReason(view.posting) !== null ||
    blockedReason(view) !== null
  );
}

export function readyToPostOffered(view: PostingView): boolean {
  return view.canPostHere && view.sheet.readyCount > 0;
}
