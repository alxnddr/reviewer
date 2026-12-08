import type { CommitSha } from "../../../shared/git";
import type { GitHubQueue, GitHubQueueItem } from "../../../shared/github-ipc";
import { samePullRequest, type PullRequest } from "../../../shared/pull-request";
import type { PreparedPullRequest } from "../../../shared/pull-request-ipc";
import type { RecentReview } from "../../../shared/review-ipc";
import { promptFor, reReviewPrompt } from "./pull-request-prompt";
import { reviewsOf } from "./recent-reviews";

// The start screen's queue, decided: GitHub's list of the open pull requests the reader reviews
// (`github:review-queue`) joined with the reviews made of them on this machine (the recents list),
// each pull request given its standing and its band. Pure, and here rather than in main, for
// three reasons the design weighed: the two answers fail apart (a GitHub failure must not blank
// the local list, so the screen holds both and joins what it has), the join over the recents list
// already lived in the renderer (`reviewedHere`, which this shares `reviewsOf` with, so the two
// agree on which review is the newest), and the stores read no other store, so the join takes both
// answers as arguments.
//
// **The standing is decided in one order** (`standingOf`), the first rule that holds winning:
//
//   1. The reader's submitted review is at GitHub's head: asked again if a request is open, else
//      waiting on the author.
//   2. A review here reads GitHub's head: in progress, not yet submitted at that head. A pending
//      review on GitHub is not a review yet (`GitHubQueueMine`), so drafts waiting land here too.
//   3. An earlier review read a known commit that is not the head (the newest review here that
//      says which, else the reader's submitted one): a re-review since that commit. A re-review is
//      only ever offered between two different commits.
//   4. A request is open and nothing of the reader's says a commit: a first review.
//   5. Something of the reader's exists but no commit is known for it (an artifact written before
//      `reviewedHead`, a review GitHub gives no commit for) and nothing is asked: waiting.
//   6. Otherwise the pull request is not the reader's to act on (a team they are on was asked, and
//      not them), and it is not in the queue.
//
// A closed union and a value-returning switch with no `default` wherever it is read, so a new
// standing is a compile error at every surface that draws one.
//
// **Review Pull Request… builds its prompt by the same rule** (`queueActionFor`): opened on a pull
// request the queue offers a re-review of, its prompt after the fetch is that re-review, since the
// same commit, whether a row's Review opened it (no checkout known, no base) or the menu did. It is
// decided from the queue's answer and the reviews here when the fetch is pressed, never from a flag
// a row hands the dialog, which the menu could not hand and a stale row could get wrong. With no
// queue loaded (gh not ready, not asked yet, failed) or a pull request the queue does not list, the
// dialog builds a first review's prompt, as it did before the queue.

/** Where the reader stands on one pull request. */
export type QueueStanding =
  /** Requested: nothing of the reader's yet, or (`again`) asked once more at a commit already
   * reviewed. */
  | { kind: "review"; again: boolean }
  /** An earlier review read `since`, and no review here reads GitHub's head. */
  | { kind: "reReview"; since: CommitSha }
  /** A review here reads GitHub's head, not submitted at that head. */
  | { kind: "inProgress" }
  /** The reader's part is done until the author moves. */
  | { kind: "waiting" };

/** How much of a pull request one review read: all of it, or only what changed since an earlier
 * review here (its base is that review's `reviewedHead`, which is what a re-review prompt asks
 * for). */
export type QueueCoverage = "whole" | "sinceEarlier";

/** One review made here of a pull request in the queue. */
export type QueueReview = {
  review: RecentReview;
  covers: QueueCoverage;
  /** Its `reviewedHead` is the commit GitHub has as the head now. */
  atHead: boolean;
};

/** One pull request of the queue, with the reviews made of it here, newest first. */
export type QueueRow = {
  item: GitHubQueueItem;
  reviews: readonly QueueReview[];
  standing: QueueStanding;
};

export type QueueBandKind = "needsReview" | "inProgress" | "waiting";

/** One band of the queue, in the order the screen draws them. */
export type QueueBand = { kind: QueueBandKind; rows: readonly QueueRow[] };

/** The bands, in order. */
const BAND_ORDER: readonly QueueBandKind[] = ["needsReview", "inProgress", "waiting"];

/** The reviews of `item`'s pull request among `recents`, newest first, each with what it covers
 * and whether it reads GitHub's head. */
function queueReviews(item: GitHubQueueItem, recents: readonly RecentReview[]): QueueReview[] {
  const of = reviewsOf(recents, item.pullRequest);
  return of.map((review, index) => {
    const base = review.summary?.base ?? null;
    // Older reviews are later in the list; one whose `reviewedHead` is this review's base is the
    // one this review started from.
    const startsAtEarlier =
      base !== null &&
      of.slice(index + 1).some((earlier) => earlier.summary?.reviewedHead === base);
    return {
      review,
      covers: startsAtEarlier ? "sinceEarlier" : "whole",
      atHead: review.summary?.reviewedHead === item.head,
    };
  });
}

/** The standing of one pull request (the header's order), or null for one that is not in the
 * queue. */
export function standingOf(
  item: GitHubQueueItem,
  reviews: readonly QueueReview[],
): QueueStanding | null {
  if (item.mine?.commit === item.head) {
    return item.requested ? { kind: "review", again: true } : { kind: "waiting" };
  }
  if (reviews.some((review) => review.atHead)) {
    return { kind: "inProgress" };
  }
  const newestRead = reviews
    .map((review) => review.review.summary?.reviewedHead ?? null)
    .find((head) => head !== null);
  const since = newestRead ?? item.mine?.commit ?? null;
  if (since !== null) {
    return { kind: "reReview", since };
  }
  if (item.requested) {
    return { kind: "review", again: false };
  }
  if (reviews.length > 0 || item.mine !== null) {
    return { kind: "waiting" };
  }
  return null;
}

/** Every pull request of `queue` that is the reader's to act on, in GitHub's order (newest
 * activity first), joined with its reviews among `recents`. */
export function queueRows(queue: GitHubQueue, recents: readonly RecentReview[]): QueueRow[] {
  return queue.items.flatMap((item) => {
    const reviews = queueReviews(item, recents);
    const standing = standingOf(item, reviews);
    return standing === null ? [] : [{ item, reviews, standing }];
  });
}

function bandOf(standing: QueueStanding): QueueBandKind {
  switch (standing.kind) {
    case "review":
    case "reReview":
      return "needsReview";
    case "inProgress":
      return "inProgress";
    case "waiting":
      return "waiting";
  }
}

/** The rows in their bands, in band order and GitHub's order inside each. An empty band is not
 * drawn, so it is not here. */
export function queueBands(rows: readonly QueueRow[]): QueueBand[] {
  return BAND_ORDER.map((kind) => ({
    kind,
    rows: rows.filter((row) => bandOf(row.standing) === kind),
  })).filter((band) => band.rows.length > 0);
}

/** A band's name on screen. */
export function bandLabel(kind: QueueBandKind): string {
  switch (kind) {
    case "needsReview":
      return "Needs your review";
    case "inProgress":
      return "Your review in progress";
    case "waiting":
      return "Waiting on the author";
  }
}

/** The action the queue offers for `pr`, from its answer (null when there is none) and the reviews
 * here: what Review Pull Request…'s prompt is built as. A first review when the queue does not list
 * `pr` or offers nothing to start on it. */
export function queueActionFor(
  queue: GitHubQueue | null,
  recents: readonly RecentReview[],
  pr: PullRequest,
): QueueAction {
  const item = queue?.items.find((queued) => samePullRequest(queued.pullRequest, pr));
  const standing = item === undefined ? null : standingOf(item, queueReviews(item, recents));
  return (standing === null ? null : queueAction(standing)) ?? { kind: "review" };
}

/** The paths of the reviews the queue draws under its pull requests, which the list below it
 * leaves out: a review appears once on the screen. */
export function claimedReviews(rows: readonly QueueRow[]): ReadonlySet<string> {
  return new Set(rows.flatMap((row) => row.reviews.map((review) => review.review.path)));
}

/** Why a pull request is in the first band, said on its row; null in the other two, where the
 * band's own name says it. */
export function standingPhrase(standing: QueueStanding): string | null {
  switch (standing.kind) {
    case "review":
      return standing.again ? "Requested again" : "Review requested";
    case "reReview":
      return "New commits since your review";
    case "inProgress":
    case "waiting":
      return null;
  }
}

/** The one action a row offers, by the kind of prompt it builds, or null for a row that offers
 * none. */
export type QueueAction = { kind: "review" } | { kind: "reReview"; since: CommitSha };

export function queueAction(standing: QueueStanding): QueueAction | null {
  switch (standing.kind) {
    case "review":
      return { kind: "review" };
    case "reReview":
      return { kind: "reReview", since: standing.since };
    case "inProgress":
    case "waiting":
      return null;
  }
}

/** The button's word for an action. */
export function actionLabel(action: QueueAction): string {
  switch (action.kind) {
    case "review":
      return "Review";
    case "reReview":
      return "Re-review";
  }
}

/** The reader's two templates, as Settings holds them. */
export type QueuePromptTemplates = { review: string; reReview: string };

/** The prompt a row's action, or Review Pull Request… by the same action, copies once the pull
 * request is fetched into its worktree and its history written: the first review's builder or the
 * re-review's, the same two every other surface uses (`lib/pull-request-prompt.ts`). A re-review's
 * `{base}` is the base branch, as the overview's is; `{since}` is the commit the standing names;
 * `history` is `{history}`'s value (`lib/prompt-history.ts`). */
export function queuePrompt(
  action: QueueAction,
  pr: PullRequest,
  base: string,
  prepared: PreparedPullRequest,
  history: string,
  templates: QueuePromptTemplates,
): string {
  switch (action.kind) {
    case "review":
      return promptFor(templates.review, pr, prepared, history);
    case "reReview":
      return reReviewPrompt(templates.reReview, pr, {
        worktree: prepared.worktree,
        base,
        since: action.since,
        head: prepared.head,
        history,
      });
  }
}

/** What a review under its pull request says about how much it read, or null for the whole pull
 * request, which needs no saying. Words, never a commit. */
export function coverageNote(covers: QueueCoverage): string | null {
  switch (covers) {
    case "whole":
      return null;
    case "sinceEarlier":
      return "Changes since the review before";
  }
}
