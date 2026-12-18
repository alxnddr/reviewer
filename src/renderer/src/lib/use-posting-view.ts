import { useMemo } from "react";
import { NO_DISCARDS } from "../../../shared/comment-discard";
import {
  connectedLogin,
  type GitHubPostFailure,
  type GitHubStatus,
} from "../../../shared/github-posting";
import { pullRequestKey, type PullRequest } from "../../../shared/pull-request";
import type { SessionId } from "../../../shared/session";
import {
  blockedSaysMore,
  postingBlocked,
  postingBlockedSentence,
  readerFor,
  type GitHubReader,
} from "@/lib/github-connection";
import { GITHUB_SETTINGS_PLACE, githubPostFailureMessage } from "@/lib/github-failure-message";
import { canPost, unverifiedReason, type PostingState } from "@/lib/github-posting";
import {
  postSheet,
  type ConversationsOnGitHub,
  type PostSheet as PostSheetModel,
} from "@/lib/github-post-sheet";
import { useGitHubStore } from "@/stores/github";
import { usePostSheetStore } from "@/stores/post-sheet";
import { usePullRequestFactsStore } from "@/stores/pull-request-facts";
import {
  selectActiveSlice,
  useReviewStore,
  selectActivePr,
  selectActiveComments,
} from "@/stores/review";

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
  const pr = useReviewStore(selectActivePr);
  const reviewedHead = useReviewStore(
    (state) => selectActiveSlice(state)?.reviewOrigin?.reviewedHead ?? null,
  );
  const recorded = useReviewStore((state) => selectActiveSlice(state)?.reviewPath != null);
  const comments = useReviewStore(selectActiveComments);
  const posting = useReviewStore((state) => selectActiveSlice(state)?.posting ?? null);
  const check = useReviewStore((state) => selectActiveSlice(state)?.githubCheck ?? null);
  const discards = useReviewStore((state) => selectActiveSlice(state)?.discards ?? NO_DISCARDS);
  const status = useGitHubStore((state) => state.status);
  const activity = usePullRequestFactsStore((state) =>
    pr === null ? null : (state.facts[pullRequestKey(pr)]?.activity ?? null),
  );
  const author = usePullRequestFactsStore((state) => {
    const info = pr === null ? null : (state.facts[pullRequestKey(pr)]?.info ?? null);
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

export function openPostSheet(sessionId: SessionId): void {
  const review = useReviewStore.getState();
  const sheet = usePostSheetStore.getState();
  // A submit made while the sheet was closed spent its draft; keeping it would offer to publish a second review.
  if (review.sessions[sessionId]?.posting.submission?.phase === "submitted") {
    sheet.dropDraft(sessionId);
  }
  review.clearSubmission(sessionId);
  sheet.open(sessionId);
}

export function submitBlocked(view: PostingView): string | null {
  if (view.canPostHere) {
    return null;
  }
  if (!canPost(view.status, view.pr)) {
    return view.status?.kind === "exposed"
      ? postingBlockedSentence("exposed")
      : `To submit a review from here, connect gh in ${GITHUB_SETTINGS_PLACE}.`;
  }
  return githubPostFailureMessage({ code: "noRecord" }, view.reader);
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

export function postingStatusShown(view: PostingView, hideBlocked = false): boolean {
  return (
    view.posting.busy ||
    view.posting.stopped !== null ||
    unverifiedReason(view.posting) !== null ||
    (!hideBlocked && blockedReason(view) !== null)
  );
}
