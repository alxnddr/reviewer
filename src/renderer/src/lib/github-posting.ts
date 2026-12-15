import type { CommitSha } from "../../../shared/git";
import {
  postableDigest,
  type GitHubCommentUrl,
  type GitHubPostedState,
  type GitHubPostFailure,
  type GitHubPostOutcome,
  type GitHubPostResponse,
  type GitHubStatus,
  type GitHubSubmitResponse,
  type PostedCommentState,
  type ReviewSubmission,
} from "../../../shared/github-posting";
import { hasPostable } from "../../../shared/postable-comment";
import type { PullRequest } from "../../../shared/pull-request";
import type { Comment } from "../../../shared/review";
import type { GitHubReader } from "./github-connection";
import { githubPostFailureMessage, postStoppedMessage } from "./github-failure-message";
import { outsideGitHubDiff, type GitHubCheckState } from "./github-links";

export type PostingState = {
  posted: GitHubPostedState | null;
  outcomes: Readonly<Record<string, GitHubPostOutcome>>;
  busy: boolean;
  headMoved: { head: CommitSha; ids: readonly string[]; submit: SubmitChoice | null } | null;
  submission: Submission | null;
  stopped: PostStop | null;
  askedAs: GitHubReader | null;
};

export const NO_POSTING: PostingState = {
  posted: null,
  outcomes: {},
  busy: false,
  headMoved: null,
  submission: null,
  stopped: null,
  askedAs: null,
};

export type SubmitChoice = { submitAs: ReviewSubmission; summary: string };

type Submission =
  | { phase: "sending"; submitAs: ReviewSubmission }
  | { phase: "failed"; submitAs: ReviewSubmission; failure: GitHubPostFailure }
  | { phase: "submitted"; submitAs: ReviewSubmission; comments: number };

type PostStop = { failure: GitHubPostFailure; ids: readonly string[] };

export type StopTally = { onGitHub: number; notPosted: number; neverTried: number };

// Counted from the posted state, not outcome kinds: a "failed" outcome can still be on GitHub.
export function stopTally(posting: PostingState, ids: readonly string[]): StopTally {
  const off = ids.filter((id) => postedStateOf(posting, id) === null);
  const untried = off.filter((id) => neverTried(posting.outcomes[id])).length;
  return {
    onGitHub: ids.length - off.length,
    notPosted: off.length - untried,
    neverTried: untried,
  };
}

function neverTried(outcome: GitHubPostOutcome | undefined): boolean {
  switch (outcome?.kind) {
    case "skipped":
      return true;
    case "posted":
    case "alreadyPending":
    case "failed":
    case undefined:
      return false;
  }
}

export function stoppedLine(posting: PostingState, reader: GitHubReader): string | null {
  const stop = posting.stopped;
  return stop === null
    ? null
    : postStoppedMessage(stop.failure, stopTally(posting, stop.ids), reader);
}

export function canPost(status: GitHubStatus | null, pr: PullRequest | null): boolean {
  return pr !== null && status?.kind === "connected";
}

export function postedStateOf(posting: PostingState, commentId: string): PostedCommentState | null {
  return posting.posted?.comments[commentId]?.state ?? null;
}

export function postedUrlOf(posting: PostingState, commentId: string): GitHubCommentUrl | null {
  return posting.posted?.comments[commentId]?.url ?? null;
}

export function editedSincePosted(posting: PostingState, comment: Comment): boolean {
  const posted = posting.posted?.comments[comment.id];
  return (
    posted !== undefined &&
    posted.postable !== null &&
    hasPostable(comment) &&
    postableDigest(comment.postable) !== posted.postable
  );
}

export function editedSincePostedHint(state: PostedCommentState, canRemoveDraft: boolean): string {
  switch (state) {
    case "pending":
      return canRemoveDraft
        ? "GitHub has the text from before your edit. Remove the draft, then post the new text."
        : "The draft on GitHub has the text from before your edit. Once Reviewer can post here, you can remove the draft and post the new text.";
    case "submitted":
      return "The comment on GitHub has the text from before your edit. Reviewer cannot change a submitted comment, so edit it on GitHub.";
  }
}

export function unverifiedReason(posting: PostingState): GitHubPostFailure | null {
  const posted = posting.posted;
  if (posted === null || Object.keys(posted.comments).length === 0) {
    return null;
  }
  return posted.unverified;
}

export function notInGitHubDiff(
  comment: Comment,
  posting: PostingState,
  check: GitHubCheckState | null,
): boolean {
  const outcome = posting.outcomes[comment.id];
  return (
    outsideGitHubDiff(check, comment.id) ||
    (outcome?.kind === "failed" && outcome.failure.code === "lineNotInDiff")
  );
}

export function postable(
  comment: Comment,
  posting: PostingState,
  check: GitHubCheckState | null,
): boolean {
  return (
    hasPostable(comment) &&
    postedStateOf(posting, comment.id) === null &&
    !notInGitHubDiff(comment, posting, check)
  );
}

export function byHandOffered(
  comment: Comment,
  posting: PostingState,
  check: GitHubCheckState | null,
  canPostHere: boolean,
): boolean {
  if (!canPostHere) {
    return true;
  }
  return postedStateOf(posting, comment.id) === null && notInGitHubDiff(comment, posting, check);
}

export function postRequestComments(
  comments: readonly Comment[],
): { id: string; postable: string }[] {
  return comments.flatMap((comment) =>
    hasPostable(comment) ? [{ id: comment.id, postable: postableDigest(comment.postable) }] : [],
  );
}

export function afterPost(
  posting: PostingState,
  ids: readonly string[],
  response: GitHubPostResponse,
): PostingState {
  const settled = { ...posting, busy: false };
  if (!response.ok) {
    if (response.failure.code === "headMoved") {
      return {
        ...settled,
        headMoved: { head: response.failure.head, ids, submit: null },
        stopped: null,
      };
    }
    const outcomes = { ...posting.outcomes };
    for (const id of ids) {
      outcomes[id] = { kind: "failed", failure: response.failure };
    }
    return {
      ...settled,
      outcomes,
      stopped: { failure: response.failure, ids },
      headMoved: null,
    };
  }
  const { outcomes, state, stoppedBy } = response.value;
  return {
    ...settled,
    posted: state,
    outcomes: { ...posting.outcomes, ...outcomes },
    stopped: stoppedBy === null ? null : { failure: stoppedBy, ids },
    headMoved: null,
  };
}

export function afterSubmit(
  posting: PostingState,
  ids: readonly string[],
  choice: SubmitChoice,
  response: GitHubSubmitResponse,
): PostingState {
  const { submitAs } = choice;
  if (!response.ok) {
    if (response.failure.code === "headMoved") {
      return {
        ...posting,
        busy: false,
        submission: null,
        stopped: null,
        headMoved: { head: response.failure.head, ids, submit: choice },
      };
    }
    return {
      ...posting,
      busy: false,
      submission: { phase: "failed", submitAs, failure: response.failure },
    };
  }
  const { post, notSubmitted } = response.value;
  const posted = afterPost(posting, ids, { ok: true, value: post });
  if (notSubmitted !== null) {
    const failure: GitHubPostFailure =
      post.stoppedBy === null ? notSubmitted : { code: "notAllPosted" };
    return { ...posted, submission: { phase: "failed", submitAs, failure } };
  }
  const wentNow = Object.entries(post.state.comments).filter(
    ([id, comment]) => comment.state === "submitted" && postedStateOf(posting, id) !== "submitted",
  ).length;
  return { ...posted, submission: { phase: "submitted", submitAs, comments: wentNow } };
}

export function credentialFailure(failure: GitHubPostFailure): boolean {
  switch (failure.code) {
    case "noToken":
    case "unauthorized":
    case "forbidden":
    case "notFound":
      return true;
    case "rateLimited":
    case "unprocessable":
    case "tooLarge":
    case "unavailable":
    case "timeout":
    case "network":
    case "badResponse":
    case "unexpected":
    case "headMoved":
    case "pendingReviewConflict":
    case "lineNotInDiff":
    case "notPullRequest":
    case "notPostable":
    case "changedSinceShown":
    case "alreadySubmitted":
    case "notPending":
    case "noRecord":
    case "recordUnreadable":
    case "debuggingEnabled":
    case "pendingReviewFull":
    case "bodyTooLong":
    case "submittedMeanwhile":
    case "ownPullRequest":
    case "nothingToSubmit":
    case "notAllPosted":
      return false;
  }
}

function credentialOutcome(outcome: GitHubPostOutcome): boolean {
  switch (outcome.kind) {
    case "failed":
      return credentialFailure(outcome.failure);
    case "skipped":
      return credentialFailure(outcome.because);
    case "posted":
    case "alreadyPending":
      return false;
  }
}

export function withoutCredentialFailures(posting: PostingState): PostingState {
  const failureGone = posting.stopped !== null && credentialFailure(posting.stopped.failure);
  const kept = Object.entries(posting.outcomes).filter(
    ([, outcome]) => !credentialOutcome(outcome),
  );
  // Same object when nothing changed, for the store's no-op guard.
  if (!failureGone && kept.length === Object.keys(posting.outcomes).length) {
    return posting;
  }
  return {
    ...posting,
    outcomes: Object.fromEntries(kept),
    ...(failureGone ? { stopped: null } : {}),
  };
}

export function pendingCount(posting: PostingState): number {
  return Object.values(posting.posted?.comments ?? {}).filter(
    (posted) => posted.state === "pending",
  ).length;
}

export type CardNote = Extract<GitHubPostOutcome, { kind: "failed" | "skipped" }>;

// Returns the stored outcome, never a copy: cards read it through a store selector.
export function cardNote(posting: PostingState, commentId: string): CardNote | null {
  const outcome = posting.outcomes[commentId];
  switch (outcome?.kind) {
    case "failed":
    case "skipped":
      return outcome;
    case "posted":
    case "alreadyPending":
    case undefined:
      return null;
  }
}

export function cardNoteText(
  note: CardNote | null,
  outsideNoteShown: boolean,
  reader: GitHubReader,
): { label: string; hint: string } | null {
  if (note === null) {
    return null;
  }
  switch (note.kind) {
    case "failed":
      if (note.failure.code === "lineNotInDiff") {
        return outsideNoteShown
          ? null
          : {
              label: "Not in GitHub's diff",
              hint: githubPostFailureMessage(note.failure, reader),
            };
      }
      return { label: "Not posted", hint: githubPostFailureMessage(note.failure, reader) };
    case "skipped":
      return {
        label: "Not posted",
        hint: `The batch stopped before this comment. ${githubPostFailureMessage(note.because, reader)}`,
      };
  }
}
