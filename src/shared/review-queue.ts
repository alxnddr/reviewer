import type { CommitSha } from "./git";
import type { GitHubQueue, GitHubQueueItem, GitHubQueueMine } from "./github-ipc";
import { samePullRequest, type PullRequest } from "./pull-request";
import type { RecentReview } from "./review-ipc";

export type QueueStanding =
  | { kind: "review"; again: boolean }
  | { kind: "reReview"; since: CommitSha }
  | { kind: "inProgress" }
  | { kind: "waiting" };

type QueueCoverage = "whole" | "sinceEarlier";

type QueueReview = {
  review: RecentReview;
  covers: QueueCoverage;
  atHead: boolean;
};

export type QueueStage =
  | { kind: "requested"; again: boolean }
  | { kind: "newCommits"; since: CommitSha }
  | { kind: "agentWorking"; pressedAt: number; action: QueuePressAction }
  | { kind: "ready"; review: RecentReview }
  | { kind: "reading"; review: RecentReview; read: number; total: number }
  | { kind: "draftsPending"; review: RecentReview; drafts: number }
  | { kind: "waiting"; mine: GitHubQueueMine["state"] | null };

export type QueuePressAction = { kind: "review" } | { kind: "reReview"; since: CommitSha };

export type QueuePress = { head: CommitSha; at: number; action: QueuePressAction };

export type QueueRun = { startedAt: number; ended: boolean };

export type PressMoment = { press: QueuePress | null; run: QueueRun | null; now: number };

export type RowPresses<Key> = {
  pressOf: (key: Key) => QueuePress | null;
  runOf: (key: Key) => QueueRun | null;
  now: number;
};

const NO_PRESSES: RowPresses<unknown> = { pressOf: () => null, runOf: () => null, now: 0 };

export const AGENT_WORKING_MS = 60 * 60 * 1000;

export type QueueRow = {
  item: GitHubQueueItem;
  reviews: readonly QueueReview[];
  standing: QueueStanding;
  stage: QueueStage;
};

export type QueueBandKind = "toRead" | "toReview" | "waiting";

export function reviewsOf(reviews: readonly RecentReview[], pr: PullRequest): RecentReview[] {
  return reviews.filter((review) => {
    const of = review.summary?.pr ?? null;
    return of !== null && samePullRequest(of, pr);
  });
}

export function queueReviews(
  item: GitHubQueueItem,
  recents: readonly RecentReview[],
): QueueReview[] {
  const of = reviewsOf(recents, item.pullRequest);
  return of.map((review, index) => {
    const base = review.summary?.base ?? null;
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

type Pressed = { press: QueuePress; run: QueueRun | null; now: number };

function pressedStage(row: Omit<QueueRow, "stage">, pressed: Pressed): QueueStage | null {
  const { press, run, now } = pressed;
  if (press.head !== row.item.head) {
    return null;
  }
  const arrived = row.reviews.find(
    (review) => review.atHead && Date.parse(review.review.modified) >= press.at,
  );
  if (arrived !== undefined) {
    return arrivedStage(arrived.review);
  }
  const runEnded = run !== null && run.ended && run.startedAt >= press.at;
  return now - press.at < AGENT_WORKING_MS && !runEnded
    ? { kind: "agentWorking", pressedAt: press.at, action: press.action }
    : null;
}

export function stageOf(row: Omit<QueueRow, "stage">, moment: PressMoment): QueueStage {
  const { item, reviews, standing } = row;
  switch (standing.kind) {
    case "waiting":
      return { kind: "waiting", mine: item.mine?.state ?? null };
    case "inProgress": {
      const atHead = reviews.find((review) => review.atHead)?.review;
      if (atHead === undefined) {
        return { kind: "waiting", mine: item.mine?.state ?? null };
      }
      return arrivedStage(atHead);
    }
    case "review":
    case "reReview": {
      const { press } = moment;
      const pressedStageNow = press === null ? null : pressedStage(row, { ...moment, press });
      if (pressedStageNow !== null) {
        return pressedStageNow;
      }
      return standing.kind === "review"
        ? { kind: "requested", again: standing.again }
        : { kind: "newCommits", since: standing.since };
    }
  }
}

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

export function queueRows(
  queue: GitHubQueue,
  recents: readonly RecentReview[],
  presses: RowPresses<PullRequest> = NO_PRESSES,
): QueueRow[] {
  return queue.items.flatMap((item) => {
    const reviews = queueReviews(item, recents);
    const standing = standingOf(item, reviews);
    if (standing === null) {
      return [];
    }
    const row = { item, reviews, standing };
    return [
      {
        ...row,
        stage: stageOf(row, {
          press: presses.pressOf(item.pullRequest),
          run: presses.runOf(item.pullRequest),
          now: presses.now,
        }),
      },
    ];
  });
}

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
