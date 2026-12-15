import type { CommitSha } from "../../../shared/git";
import {
  POST_BATCH_MAX,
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
  submissionNeedsContent,
} from "../../../shared/github-posting";
import { countLabel } from "../../../shared/plural";
import { isDiscarded, type CommentDiscards } from "../../../shared/comment-discard";
import { hasPostable } from "../../../shared/postable-comment";
import type { PullRequest } from "../../../shared/pull-request";
import type { Comment } from "../../../shared/review";
import type { GitHubReader } from "./github-connection";
import { githubPostFailureMessage, postStoppedMessage } from "./github-failure-message";
import { outsideGitHubDiff, type GitHubCheckState } from "./github-links";
import { overlappingThreads, type OverlapInput, type OverlapThread } from "./pull-request-activity";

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

export type Submission =
  | { phase: "sending"; submitAs: ReviewSubmission }
  | { phase: "failed"; submitAs: ReviewSubmission; failure: GitHubPostFailure }
  | { phase: "submitted"; submitAs: ReviewSubmission; comments: number };

export type PostStop = { failure: GitHubPostFailure; ids: readonly string[] };

export type StopTally = { onGitHub: number; notPosted: number; neverTried: number };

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

function notInGitHubDiff(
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

export type PostSheetAction = "holdBack" | "post" | "include" | "removeDraft";

export type PostSheetRow =
  | {
      group: "ready";
      comment: Comment;
      lastFailure: CardNote | null;
      conversations: readonly OverlapThread[];
      actions: readonly PostSheetAction[];
    }
  | {
      group: "heldBack";
      comment: Comment;
      conversations: readonly OverlapThread[];
      actions: readonly PostSheetAction[];
    }
  | {
      group: "onGitHub";
      comment: Comment;
      state: PostedCommentState;
      url: GitHubCommentUrl | null;
      edited: boolean;
      actions: readonly PostSheetAction[];
    }
  | { group: "cannotPost"; comment: Comment; actions: readonly PostSheetAction[] };

export type PostSheetGroup = PostSheetRow["group"];

export type ConversationsOnGitHub = Omit<OverlapInput, "comments">;

export type PostSheetInput = {
  comments: readonly Comment[];
  posting: PostingState;
  check: GitHubCheckState | null;
  discards: CommentDiscards;
  conversations: ConversationsOnGitHub | null;
  canPostHere: boolean;
};

export type PostSheet = {
  rows: readonly PostSheetRow[];
  batch: readonly Comment[];
  readyCount: number;
  pending: number;
};

function conversationsAt(
  comment: Comment,
  conversations: ConversationsOnGitHub | null,
): readonly OverlapThread[] {
  return conversations === null
    ? []
    : overlappingThreads({ ...conversations, comments: [comment] });
}

function sheetRow(comment: Comment, input: PostSheetInput): PostSheetRow {
  const { posting, canPostHere } = input;
  const state = postedStateOf(posting, comment.id);
  if (state !== null) {
    return {
      group: "onGitHub",
      comment,
      state,
      url: postedUrlOf(posting, comment.id),
      edited: editedSincePosted(posting, comment),
      actions: state === "pending" && canPostHere ? ["removeDraft"] : [],
    };
  }
  if (notInGitHubDiff(comment, posting, input.check)) {
    return { group: "cannotPost", comment, actions: [] };
  }
  const conversations = conversationsAt(comment, input.conversations);
  if (isDiscarded(input.discards, comment)) {
    return { group: "heldBack", comment, conversations, actions: ["include"] };
  }
  return {
    group: "ready",
    comment,
    lastFailure: cardNote(posting, comment.id),
    conversations,
    actions: canPostHere ? ["holdBack", "post"] : ["holdBack"],
  };
}

export function postSheet(input: PostSheetInput): PostSheet {
  const rows = input.comments.flatMap((comment) =>
    hasPostable(comment) ? [sheetRow(comment, input)] : [],
  );
  const batch = postAllBatch(rows);
  return {
    rows,
    batch,
    readyCount: rows.filter((row) => row.group === "ready").length,
    pending: pendingCount(input.posting),
  };
}

export function rowsIn<Group extends PostSheetGroup>(
  rows: readonly PostSheetRow[],
  group: Group,
): Extract<PostSheetRow, { group: Group }>[] {
  return rows.filter((row): row is Extract<PostSheetRow, { group: Group }> => row.group === group);
}

export function postAllBatch(rows: readonly PostSheetRow[]): Comment[] {
  return rowsIn(rows, "ready")
    .map((row) => row.comment)
    .slice(0, POST_BATCH_MAX);
}

export function postBatchLabel(batch: number, ready: number): string {
  if (batch < ready) {
    return `Post ${batch} of ${ready}`;
  }
  return batch === 1 ? "Post 1 as a draft" : `Post ${batch} as drafts`;
}

export type ConversationNote = { text: string; url: string | null };

export function conversationNote(threads: readonly OverlapThread[]): ConversationNote | null {
  const [first] = threads;
  if (first === undefined) {
    return null;
  }
  const authors = [...new Set(threads.map((thread) => thread.author))];
  const [only] = authors;
  if (authors.length === 1 && only !== undefined) {
    const one = threads.length === 1;
    const what = one ? "an open conversation" : "open conversations";
    return {
      text: only === "you" ? `You have ${what} here` : `${only} has ${what} here`,
      url: first.url,
    };
  }
  const named = authors.map((author) => (author === "you" ? "You" : author));
  const joined = `${named.slice(0, -1).join(", ")} and ${named.at(-1) ?? ""}`;
  return { text: `${joined} have open conversations here`, url: first.url };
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

export type SubmitPanelInput = {
  choice: SubmitChoice;
  posting: number;
  pending: number;
  ownPullRequest: boolean;
};

export type SubmitPanel = {
  whatGoes: string;
  blocked: Extract<GitHubPostFailure["code"], "ownPullRequest" | "nothingToSubmit"> | null;
};

export function submitPanel(input: SubmitPanelInput): SubmitPanel {
  const { choice, posting, pending, ownPullRequest } = input;
  const blocked =
    ownPullRequest && choice.submitAs !== "comment"
      ? "ownPullRequest"
      : submissionNeedsContent(choice.submitAs) &&
          posting + pending === 0 &&
          choice.summary.trim() === ""
        ? "nothingToSubmit"
        : null;
  return { whatGoes: whatGoes(posting, pending), blocked };
}

function whatGoes(posting: number, pending: number): string {
  const already = pending === 1 ? "the one already pending" : `the ${pending} already pending`;
  if (posting > 0 && pending > 0) {
    return `Posts ${countLabel(posting, "comment")}, then submits ${posting === 1 ? "it" : "them"} with ${already} on GitHub.`;
  }
  if (posting > 0) {
    return `Posts ${countLabel(posting, "comment")} and submits ${posting === 1 ? "it" : "them"} with your review.`;
  }
  if (pending > 0) {
    return pending === 1
      ? "Submits the comment pending on GitHub."
      : `Submits the ${pending} comments pending on GitHub.`;
  }
  return "No comments go with it.";
}

export function submittedSentence(submitAs: ReviewSubmission, comments: number): string {
  const what = submittedAs(submitAs);
  return comments === 0 ? `${what}.` : `${what}, with ${countLabel(comments, "comment")}.`;
}

function submittedAs(submitAs: ReviewSubmission): string {
  switch (submitAs) {
    case "comment":
      return "Your review was submitted as a comment";
    case "approve":
      return "You approved the pull request";
    case "requestChanges":
      return "You requested changes";
  }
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
