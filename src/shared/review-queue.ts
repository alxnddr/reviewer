import type { CommitSha } from "./git";
import type { GitHubQueue, GitHubQueueItem, GitHubQueueMine } from "./github-ipc";
import { samePullRequest, type PullRequest } from "./pull-request";
import type { RecentReview } from "./review-ipc";

// Where the reader stands on each pull request of their review queue: GitHub's list of the open
// pull requests they review (`github:review-queue`) joined with the reviews made of them on this
// machine (the recents list), each given its standing and its band. Pure and node-free.
//
// **Shared, not the renderer's, because two places decide "Needs your review".** The start screen
// draws the bands (`renderer/src/lib/review-queue.ts` holds their words), and main's background
// check (`main/queue-watch/`, through `shared/queue-watch.ts`) tells the reader when a pull request
// newly enters the first band. One decision in one module, so the notification and the row it
// points at cannot disagree about whether a pull request needs the reader. Each caller still holds
// the two answers apart and joins what it has: they fail independently, and a GitHub failure must
// not blank the local list.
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

/** What the reader does next about one pull request: the start tab draws one line and at most
 * one button for each (`renderer/src/lib/review-queue.ts`). Derived from the standing, the newest
 * review here at GitHub's head, its read progress and posting record, and the reader's last
 * press of Review for the pull request. */
export type QueueStage =
  | { kind: "requested"; again: boolean }
  | { kind: "newCommits"; since: CommitSha }
  /** Review was pressed at GitHub's head `pressedAt` ms since the epoch, and no review of that
   * head has arrived. */
  | { kind: "agentWorking"; pressedAt: number; action: QueuePressAction }
  /** A review of the head arrived and nobody has read into it. */
  | { kind: "ready"; review: RecentReview }
  | { kind: "reading"; review: RecentReview; read: number; total: number }
  | { kind: "draftsPending"; review: RecentReview; drafts: number }
  | { kind: "waiting"; mine: GitHubQueueMine["state"] | null };

/** Which prompt a press of Review builds. */
export type QueuePressAction = { kind: "review" } | { kind: "reReview"; since: CommitSha };

/** A press of Review or Re-review for a pull request, at the head GitHub had then. */
export type QueuePress = { head: CommitSha; at: number; action: QueuePressAction };

/** The latest run of the reader's command for a pull request, as much as a stage needs: when it
 * started, in ms since the epoch, and whether it has ended. */
export type QueueRun = { startedAt: number; ended: boolean };

/** How long a press reads as "your agent is reviewing". An agent the reader started by hand can
 * give up without the app knowing, so after an hour with no review of that head the row offers
 * Review again. */
export const AGENT_WORKING_MS = 60 * 60 * 1000;

/** One pull request of the queue, with the reviews made of it here, newest first. */
export type QueueRow = {
  item: GitHubQueueItem;
  reviews: readonly QueueReview[];
  standing: QueueStanding;
  stage: QueueStage;
};

export type QueueBandKind = "toRead" | "toReview" | "waiting";

/** Every review in the list that is of `pr`, newest first, in the list's own order: main sorts it
 * by `modified`, and nothing here re-sorts, so this, the renderer's `reviewedHere` and the queue
 * agree on which review of a pull request is the newest. */
export function reviewsOf(reviews: readonly RecentReview[], pr: PullRequest): RecentReview[] {
  return reviews.filter((review) => {
    const of = review.summary?.pr ?? null;
    return of !== null && samePullRequest(of, pr);
  });
}

/** The reviews of `item`'s pull request among `recents`, newest first, each with what it covers
 * and whether it reads GitHub's head. */
export function queueReviews(
  item: GitHubQueueItem,
  recents: readonly RecentReview[],
): QueueReview[] {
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

/** The stage of a pull request whose standing is `standing`. A press counts only at the head it
 * was made at, until a review of that head written since the press arrives, the run of the
 * reader's command it started ends, or `AGENT_WORKING_MS` passes. */
export function stageOf(
  row: Omit<QueueRow, "stage">,
  press: QueuePress | null,
  run: QueueRun | null,
  now: number,
): QueueStage {
  const { item, reviews, standing } = row;
  switch (standing.kind) {
    case "waiting":
      return { kind: "waiting", mine: item.mine?.state ?? null };
    case "inProgress": {
      const atHead = reviews.find((review) => review.atHead)?.review;
      // `inProgress` means a review here reads the head; the fallback only keeps the type closed.
      if (atHead === undefined) {
        return { kind: "waiting", mine: item.mine?.state ?? null };
      }
      return arrivedStage(atHead);
    }
    case "review":
    case "reReview": {
      if (press !== null && press.head === item.head) {
        // A re-request with no push leaves the head where the reader's GitHub review was, so a
        // review of it here does not move the standing off "review again"; only its time says
        // whether it is the one the press asked for.
        const arrived = reviews.find(
          (review) => review.atHead && Date.parse(review.review.modified) >= press.at,
        );
        if (arrived !== undefined) {
          return arrivedStage(arrived.review);
        }
        // A press's time is taken before it starts the command, so a run started at or after it is
        // the press's own, and its end without a review is the agent giving up.
        const runEnded = run !== null && run.ended && run.startedAt >= press.at;
        if (now - press.at < AGENT_WORKING_MS && !runEnded) {
          return { kind: "agentWorking", pressedAt: press.at, action: press.action };
        }
      }
      return standing.kind === "review"
        ? { kind: "requested", again: standing.again }
        : { kind: "newCommits", since: standing.since };
    }
  }
}

/** The stage of a review of the head that has arrived: drafts pending, read into, or not yet. */
function arrivedStage(review: RecentReview): QueueStage {
  const summary = review.summary;
  if (summary !== null && summary.pending > 0) {
    return { kind: "draftsPending", review, drafts: summary.pending };
  }
  const progress = review.progress;
  if (progress !== null && progress.read > 0) {
    return { kind: "reading", review, read: progress.read, total: progress.total };
  }
  return { kind: "ready", review };
}

/** Every pull request of `queue` that is the reader's to act on, in GitHub's order (newest
 * activity first), joined with its reviews among `recents` and given its stage. */
export function queueRows(
  queue: GitHubQueue,
  recents: readonly RecentReview[],
  pressOf: (pr: PullRequest) => QueuePress | null = () => null,
  runOf: (pr: PullRequest) => QueueRun | null = () => null,
  now: number = 0,
): QueueRow[] {
  return queue.items.flatMap((item) => {
    const reviews = queueReviews(item, recents);
    const standing = standingOf(item, reviews);
    if (standing === null) {
      return [];
    }
    const row = { item, reviews, standing };
    return [
      { ...row, stage: stageOf(row, pressOf(item.pullRequest), runOf(item.pullRequest), now) },
    ];
  });
}

/** The band a stage is drawn in. */
export function queueBandOf(stage: QueueStage): QueueBandKind {
  switch (stage.kind) {
    case "ready":
    case "reading":
    case "draftsPending":
      return "toRead";
    case "requested":
    case "newCommits":
    case "agentWorking":
      return "toReview";
    case "waiting":
      return "waiting";
  }
}
