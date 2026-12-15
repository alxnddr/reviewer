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

// The decisions behind posting comments to a pull request (Layer C), as pure functions over the
// session's posting state: which comments may be picked for the batch, what a post's answer does
// to the state, and whether the reader can post to the pull request at all (`canPost`). The store
// (`stores/review/posting.ts`) calls these and the bridge; the cards and the rail draw what they
// say. Main decides everything that matters again — this is what the screen offers, not what
// GitHub gets.
//
// **Two ways to post, both a click in the window:** Post on one comment (its card, or its row in
// the Post to GitHub sheet), or the sheet's Post N as drafts for the rest. The sheet
// (`components/PostSheet.tsx`) draws `postSheet`'s rows, and the rest is its Ready group
// (`postAllBatch`): every comment that can go, less the ones the reader discarded. Every post is a
// pending draft; the review is submitted only from the sheet's submit panel (`submitPanel`), which
// posts the same Ready group first. A comment that cannot go is not offered at all: one with no text for the
// author, one already pending or submitted, and one GitHub's own diff leaves out (B4's answer
// when GitHub gave one, or GitHub's refusal of its lines when it was posted).
//
// **One selection, and it is the discard.** The sheet's Hold back writes a discard through the
// same store action the card's Discard uses (`setCommentDiscard`), and Include restores it. The
// sheet keeps no selection and draws no checkbox: a second, posting-only selection would have to
// be kept in step with the discards on the cards and the tally in the rail, and the first time it
// was not, the reader would post a comment they had discarded. So the sheet's rows, the cards,
// the rail's count and what the primary button sends are all read off the same three things —
// the comments, the discards and `PostingState` — by
// `postSheet`, and `postAllBatch` is its Ready group, not a second rule beside it.

/** One session's posting state. Derived, never persisted — the record of what was posted is
 * main's (`GitHubPostRecord`), re-asked when the session derives. */
export type PostingState = {
  /** Where the comments stand on GitHub as main last said, or null until it has. */
  posted: GitHubPostedState | null;
  /** What the last post or removal came to for each comment it touched, until the next one. */
  outcomes: Readonly<Record<string, GitHubPostOutcome>>;
  /** A post or a removal is on its way — the controls stand down until it answers. */
  busy: boolean;
  /** Waiting on the reader: the pull request moved past the reviewed commit, and posting pins
   * these comments to the reviewed one anyway — and then submits, when it was a submit. */
  headMoved: { head: CommitSha; ids: readonly string[]; submit: SubmitChoice | null } | null;
  /** The last submit of the review from the sheet's panel, until the panel is opened again. */
  submission: Submission | null;
  /** The last post that stopped, and how far it got, until the next post or removal. */
  stopped: PostStop | null;
  /** Who the last post or removal was asked as, by the status the window held when it asked —
   * what `failure` and the cards' notes are worded for. Not the reader now: a post refused
   * because gh's sign-in is gone changes the status a moment later
   * (`IpcEvent.githubConnectionChanged`), and its words must still name gh, not a token. Null
   * before the first. */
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

/** How the reader chose to submit: as what, and the summary that goes with it. */
export type SubmitChoice = { submitAs: ReviewSubmission; summary: string };

/** A submit on its way, refused, or done — with how many comments went with the review. */
export type Submission =
  | { phase: "sending"; submitAs: ReviewSubmission }
  | { phase: "failed"; submitAs: ReviewSubmission; failure: GitHubPostFailure }
  | { phase: "submitted"; submitAs: ReviewSubmission; comments: number };

/** A post that stopped: what stopped it, and the comments it was asked to post (one for a card's
 * or a row's Post). How far it got is not kept here: the line on the rail's foot and over the
 * sheet (`stoppedLine`) counts it, each time it is drawn, off the same posted state the sheet's
 * groups and the cards' marks are drawn from (`stopTally`). */
export type PostStop = { failure: GitHubPostFailure; ids: readonly string[] };

/** Where the comments a stopped post was asked about stand now: on GitHub, pending or submitted,
 * whoever put them there; not on GitHub after the post tried them; and never tried, because it
 * stopped before them.
 *
 * **Read off the posted state, never counted from the outcomes' kinds.** Two fixes counted kinds
 * and each was wrong beside the sheet in a case the other got right, because a kind does not say
 * whether GitHub holds the comment: main answers `failed` (`submittedMeanwhile`) for a thread
 * GitHub added to a review the reader had just submitted, `failed` (`alreadySubmitted`) for one
 * that went out with an earlier review, `alreadyPending` for one that was there before this post,
 * and `posted` for one whose answer was lost and then found on read-back. The posted state holds
 * each of them, and `postSheet` draws its On GitHub group from it, so a line counted from it
 * cannot disagree with that group. Only "never tried" is read off an outcome: it is what the
 * card and the sheet's row of such a comment say (`cardNoteText`). */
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

/** Whether a comment's last outcome says the post stopped before trying it. A closed switch, so a
 * new outcome kind is a compile error here until it is sorted. */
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

/** The line that says why the last post stopped, worded for whoever it was asked as, or null
 * when none did. */
export function stoppedLine(posting: PostingState, reader: GitHubReader): string | null {
  const stop = posting.stopped;
  return stop === null
    ? null
    : postStoppedMessage(stop.failure, stopTally(posting, stop.ids), reader);
}

/** Whether the window offers to post to `pr` — Post, the sheet's batch, removing a draft: gh is
 * signed in, which also says this run is not one main refuses posting for. The one question every
 * posting control asks; main decides again when the click arrives. */
export function canPost(status: GitHubStatus | null, pr: PullRequest | null): boolean {
  return pr !== null && status?.kind === "connected";
}

/** Where one comment stands on GitHub, or null for not posted. */
export function postedStateOf(posting: PostingState, commentId: string): PostedCommentState | null {
  return posting.posted?.comments[commentId]?.state ?? null;
}

/** Where a posted comment lives on GitHub, when main recorded it — what the card's Pending and
 * Submitted marks link to. Null for a comment not posted, or posted before the address was kept. */
export function postedUrlOf(posting: PostingState, commentId: string): GitHubCommentUrl | null {
  return posting.posted?.comments[commentId]?.url ?? null;
}

/** Whether a comment's postable text has been edited since it went to GitHub — which still has
 * the words from before. Known only when the record kept a digest of what went. */
export function editedSincePosted(posting: PostingState, comment: Comment): boolean {
  const posted = posting.posted?.comments[comment.id];
  return (
    posted !== undefined &&
    posted.postable !== null &&
    hasPostable(comment) &&
    postableDigest(comment.postable) !== posted.postable
  );
}

/** What "Edited since posted" says about a comment GitHub holds older words of, for the sheet's
 * row and the card alike. The advice depends on what the reader can do from here: a pending draft
 * can be removed and posted again only while Remove draft is offered (`canRemoveDraft`, which the
 * window offers only while it can post), and a submitted comment is out of Reviewer's reach for
 * good, since the app changes nothing that is published. */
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

/** Why the posted states on screen were not checked against GitHub just now, or null when they
 * were — or when there is nothing on GitHub to check. */
export function unverifiedReason(posting: PostingState): GitHubPostFailure | null {
  const posted = posting.posted;
  if (posted === null || Object.keys(posted.comments).length === 0) {
    return null;
  }
  return posted.unverified;
}

/** Whether GitHub's diff leaves the comment's lines out: B4's check said so, or GitHub refused
 * them when the comment was posted (`lineNotInDiff`). Both are about the reviewed commit, which
 * does not change, so posting it again would only be refused again. */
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

/** Whether a comment may be picked, or posted on its own: it has text for the author, it is not
 * already on GitHub, and GitHub's diff carries its lines as far as GitHub has said. */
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

// --- the Post to GitHub sheet ----------------------------------------------------------------

/** What a row of the sheet offers, in the order it draws them. */
export type PostSheetAction = "holdBack" | "post" | "include" | "removeDraft";

/** One comment with text for the author, as the sheet lists it, by group:
 *
 * - `ready`: it may go and is not discarded. `lastFailure` is what stopped its last post,
 *   when one did; Post tries again.
 * - `heldBack`: it may go, but the reader discarded it.
 * - `onGitHub`: pending or submitted. `edited` when its text changed after it went.
 * - `cannotPost`: GitHub's diff leaves its lines out (`notInGitHubDiff`), the one reason a
 *   comment with text cannot go that the reader cannot change from here.
 *
 * `conversations` are other people's open threads on the same lines (`overlappingThreads`), so the
 * reader does not post what is already being discussed. */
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

/** What the threads on GitHub are compared against: everything `overlappingThreads` reads but
 * the comments, or null when the activity was not read — the sheet and the cards never ask for
 * it themselves. */
export type ConversationsOnGitHub = Omit<OverlapInput, "comments">;

export type PostSheetInput = {
  comments: readonly Comment[];
  posting: PostingState;
  check: GitHubCheckState | null;
  discards: CommentDiscards;
  conversations: ConversationsOnGitHub | null;
  /** Whether the window may post here at all: `canPost`, and a review that has a record to post
   * through (`reviewPath`). Without it no row offers Post or Remove draft. */
  canPostHere: boolean;
};

/** The sheet: every comment with text for the author, in the review's own order. */
export type PostSheet = {
  rows: readonly PostSheetRow[];
  /** What the primary button sends (`postAllBatch`). */
  batch: readonly Comment[];
  /** How many are in the Ready group, which is more than `batch` past `POST_BATCH_MAX`. */
  readyCount: number;
  /** Drafts pending on GitHub (`pendingCount`). */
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

/** The Post to GitHub sheet's rows and its primary button's batch, from the comments, the marks
 * and the posting state — the one reading of them every posting surface draws. */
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

/** The rows of one group, in the review's order. */
export function rowsIn<Group extends PostSheetGroup>(
  rows: readonly PostSheetRow[],
  group: Group,
): Extract<PostSheetRow, { group: Group }>[] {
  return rows.filter((row): row is Extract<PostSheetRow, { group: Group }> => row.group === group);
}

/** What the primary button sends: the Ready group, in the review's own order, up to what one
 * post takes (`POST_BATCH_MAX`) — a longer review takes a second click, which the button's label
 * shows (`postBatchLabel`). */
export function postAllBatch(rows: readonly PostSheetRow[]): Comment[] {
  return rowsIn(rows, "ready")
    .map((row) => row.comment)
    .slice(0, POST_BATCH_MAX);
}

/** The primary button's words: how many go, and that they go as drafts. */
export function postBatchLabel(batch: number, ready: number): string {
  if (batch < ready) {
    return `Post ${batch} of ${ready}`;
  }
  return batch === 1 ? "Post 1 as a draft" : `Post ${batch} as drafts`;
}

/** The one faint line a row or a card says about other people's open threads on its lines, and
 * the first thread's address for its link — or null when there are none. */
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

/** Whether a card offers its by-hand route out — Copy, and Copy & open on GitHub — or leaves the
 * text to Post: by hand while the window cannot post here, and for a comment GitHub's diff
 * leaves out, which GitHub would refuse as a line comment; not while Post is offered, or once
 * the comment is on GitHub. */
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

/** What the post request says about each comment: its id and a digest of the text the reader
 * is looking at, which main checks against the text it holds (`shared/github-posting.ts`). */
export function postRequestComments(
  comments: readonly Comment[],
): { id: string; postable: string }[] {
  return comments.flatMap((comment) =>
    hasPostable(comment) ? [{ id: comment.id, postable: postableDigest(comment.postable) }] : [],
  );
}

/** The posting state after a post's answer, for the comments it was about (`ids`):
 *
 * - every comment's outcome recorded for its card, and the posted states replaced by main's;
 * - `headMoved` held for the reader to answer, nothing else changed;
 * - any other failure that stopped the post before a comment was tried, kept for the rail, and
 *   noted on each card asked; the posted states stay as they were, since main wrote nothing;
 * - a post that stopped partway keeps what stopped it and the comments it was asked about, for
 *   the rail (`stoppedLine`); the ones it did not reach carry `skipped` for their cards. */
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

/** The posting state after a submit's answer: what posting came to, as `afterPost` reads it, and
 * the submission done or refused. A moved head is the same question a post asks, remembering the
 * choice so that "Submit anyway" submits. A post that stopped partway says so over the sheet
 * (`stopped`), so the panel says only that the review did not go. */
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

// --- the submit panel ------------------------------------------------------------------------

/** What the submit panel says and allows, from the reader's choice and what would go with it. */
export type SubmitPanelInput = {
  choice: SubmitChoice;
  /** Comments the submit posts first: the sheet's batch. */
  posting: number;
  /** Drafts already pending on GitHub, which go with the review. */
  pending: number;
  /** Whether the pull request is the reader's own, which GitHub lets them only comment on. */
  ownPullRequest: boolean;
};

export type SubmitPanel = {
  /** What goes, in one line. */
  whatGoes: string;
  /** Why Submit is not offered for this choice, or null when it is. */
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

/** The panel's sentence for a submitted review: as what, and how many comments went. */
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

/** Whether `failure` is about the credential the post was asked as: one whose sentence
 * (`githubPostFailureMessage`) tells the reader to fix their connection, or says who could not see
 * the pull request. Such a failure is out of date once a new credential can post — the reader
 * signed gh in again — and `withoutCredentialFailures` drops it then. Any
 * other failure is about the network, GitHub, the pull request or the comment, and a new sign-in
 * changes none of those, so it stays until the next post; so does `debuggingEnabled`, a run that
 * cannot post whatever the credential. A closed switch, so a new code is a compile error here
 * until it is sorted. */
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

/** Whether a card's outcome is a failure about the old credential, its own or the batch's that
 * stopped before it. */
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

/** The posting state with every failure about the old credential gone — the rail's and each
 * card's "Not posted" — for a connection that can post to the pull request again. The same object
 * when there was none, so the store's no-op guard holds. */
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

/** How many comments are pending on GitHub, which a submit takes with it. */
export function pendingCount(posting: PostingState): number {
  return Object.values(posting.posted?.comments ?? {}).filter(
    (posted) => posted.state === "pending",
  ).length;
}

/** What a card says about its last post, when that did not post it: `failed` with why, or
 * `skipped` — the batch stopped before it — with what stopped the batch. Null otherwise.
 *
 * **The outcome itself, never a copy.** Cards read this through a store selector, and a selector
 * that built a new object on every call would hand React a new snapshot each render — an update
 * loop that blanks the window. The two outcome shapes are this type's shapes, so the stored
 * object is returned as it is. */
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

/** The quiet word a card shows for its last post when that did not post it, with the reason for
 * its tooltip — or null. A `lineNotInDiff` failure says nothing when B4's "Not in GitHub's diff"
 * note is already on the card (`outsideNoteShown`): one fact, said once. */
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
