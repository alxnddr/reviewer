import type { GitHubQueue, GitHubQueueMine } from "../../../shared/github-ipc";
import { samePullRequest, type PullRequest } from "../../../shared/pull-request";
import type { PreparedPullRequest } from "../../../shared/pull-request-ipc";
import type { RecentReview } from "../../../shared/review-ipc";
import {
  queueBandOf,
  queueReviews,
  standingOf,
  type QueueBandKind,
  type QueuePressAction,
  type QueueRow,
  type QueueStage,
  type QueueStanding,
} from "../../../shared/review-queue";
import { countLabel } from "../../../shared/plural";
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

const BAND_ORDER: readonly QueueBandKind[] = ["toRead", "toReview", "waiting"];

/** The rows in their bands, in band order and GitHub's order inside each. An empty band is not
 * drawn, so it is not here. */
export function queueBands(rows: readonly QueueRow[]): QueueBand[] {
  return BAND_ORDER.map((kind) => ({
    kind,
    rows: rows.filter((row) => queueBandOf(row.stage) === kind),
  })).filter((band) => band.rows.length > 0);
}

/** A band's name on screen. */
export function bandLabel(kind: QueueBandKind): string {
  switch (kind) {
    case "toRead":
      return "To read";
    case "toReview":
      return "To review";
    case "waiting":
      return "Waiting on others";
  }
}

/** How a row's state line is drawn: the accent for a review waiting to be read, quiet for a row
 * the reader has nothing to do on, plain otherwise; and the mark before the words. */
export type StageLine = {
  text: string;
  tone: "accent" | "plain" | "quiet";
  mark: "dot" | "ring" | "spinner" | null;
};

/** The one line a row says about its stage. */
export function stageLine(stage: QueueStage, now: number): StageLine {
  switch (stage.kind) {
    case "requested":
      return {
        text: stage.again ? "Requested again" : "Review requested",
        tone: "plain",
        mark: null,
      };
    case "newCommits":
      return { text: "New commits since your review", tone: "plain", mark: null };
    case "agentWorking":
      return {
        text: `Your agent is reviewing · ${minutesSince(stage.pressedAt, now)}`,
        tone: "quiet",
        mark: "spinner",
      };
    case "ready":
      return { text: `Review ready · ${findingsCount(stage.review)}`, tone: "accent", mark: "dot" };
    case "reading":
      return {
        text: stage.total > 0 ? `${stage.read} of ${stage.total} files read` : "Reading",
        tone: "plain",
        mark: "ring",
      };
    case "draftsPending":
      return {
        text: `${countLabel(stage.drafts, "draft")} pending on GitHub`,
        tone: "plain",
        mark: null,
      };
    case "waiting":
      return { text: waitingWords(stage.mine), tone: "quiet", mark: null };
  }
}

function minutesSince(at: number, now: number): string {
  const minutes = Math.floor(Math.max(0, now - at) / 60_000);
  return minutes < 1 ? "just now" : `${minutes} min`;
}

function findingsCount(review: RecentReview): string {
  const summary = review.summary;
  if (summary === null || summary.comments === 0) {
    return "no findings";
  }
  const findings = countLabel(summary.comments, "finding");
  return summary.blocking > 0 ? `${findings}, ${summary.blocking} blocking` : findings;
}

function waitingWords(mine: GitHubQueueMine["state"] | null): string {
  switch (mine) {
    case "approved":
      return "You approved";
    case "changesRequested":
      return "You asked for changes";
    case "commented":
      return "You commented";
    case "dismissed":
      return "Your review was dismissed";
    case null:
      return "Waiting on the author";
  }
}

/** The one button a row offers: a press that fetches and hands the agent a prompt, the review
 * opened, or the pull request's Files tab where the drafts are submitted. */
export type StageButton =
  | { kind: "press"; action: QueueAction; label: string }
  | { kind: "open"; path: string; label: string; primary: boolean }
  | { kind: "finish"; label: string };

export function stageButton(stage: QueueStage): StageButton | null {
  switch (stage.kind) {
    case "requested":
      return { kind: "press", action: { kind: "review" }, label: "Review" };
    case "newCommits":
      return {
        kind: "press",
        action: { kind: "reReview", since: stage.since },
        label: "Re-review",
      };
    case "ready":
      return { kind: "open", path: stage.review.path, label: "Read", primary: true };
    case "reading":
      return { kind: "open", path: stage.review.path, label: "Continue", primary: false };
    case "draftsPending":
      return { kind: "finish", label: "Finish on GitHub" };
    case "agentWorking":
    case "waiting":
      return null;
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

/** The kind of prompt a press builds. */
export type QueueAction = QueuePressAction;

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
