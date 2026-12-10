import type { CommitSha } from "../../../shared/git";
import type { GitHubQueue } from "../../../shared/github-ipc";
import { samePullRequest, type PullRequest } from "../../../shared/pull-request";
import type { PreparedPullRequest } from "../../../shared/pull-request-ipc";
import type { RecentReview } from "../../../shared/review-ipc";
import {
  queueBandOf,
  queueReviews,
  standingOf,
  type QueueBandKind,
  type QueueCoverage,
  type QueueRow,
  type QueueStanding,
} from "../../../shared/review-queue";
import { promptFor, reReviewPrompt } from "./pull-request-prompt";

// The start screen's queue, in the window's words and actions. The join itself (GitHub's queue
// with the reviews here, each pull request's standing and band) is pure and shared,
// `shared/review-queue.ts`, because main's background check needs the same standing to say when a
// pull request newly needs the reader, and the two must not disagree. What stays here is the
// screen's: the bands in drawing order, their names and phrases, the one action a row offers and
// the prompt it copies. The screen still holds the two answers apart (a GitHub failure must not
// blank the local list) and joins what it has; the stores read no other store, so the join takes
// both answers as arguments.
//
// **Review Pull Request… builds its prompt by the same rule** (`queueActionFor`): opened on a pull
// request the queue offers a re-review of, its prompt after the fetch is that re-review, since the
// same commit, whether a row's Review opened it (no checkout known, no base) or the menu did. It is
// decided from the queue's answer and the reviews here when the fetch is pressed, never from a flag
// a row hands the dialog, which the menu could not hand and a stale row could get wrong. With no
// queue loaded (gh not ready, not asked yet, failed) or a pull request the queue does not list, the
// dialog builds a first review's prompt, as it did before the queue.

/** One band of the queue, in the order the screen draws them. */
export type QueueBand = { kind: QueueBandKind; rows: readonly QueueRow[] };

/** The bands, in order. */
const BAND_ORDER: readonly QueueBandKind[] = ["needsReview", "inProgress", "waiting"];

/** The rows in their bands, in band order and GitHub's order inside each. An empty band is not
 * drawn, so it is not here. */
export function queueBands(rows: readonly QueueRow[]): QueueBand[] {
  return BAND_ORDER.map((kind) => ({
    kind,
    rows: rows.filter((row) => queueBandOf(row.standing) === kind),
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
