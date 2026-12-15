import type { CommitSha } from "./git";
import type { LocalBranch, LocalBranchesResponse, LocalRepo } from "./local-branches-ipc";
import type { RecentReview } from "./review-ipc";
import {
  AGENT_WORKING_MS,
  type QueuePress,
  type QueuePressAction,
  type QueueRun,
} from "./review-queue";

// Where the reader stands on each of their own branches: the projects scan
// (`local:branches`) joined with the reviews made here, each branch given one stage. Pure and
// node-free; the start screen draws it (`components/BranchRows.tsx`). A branch's lifecycle is not
// a pull request's, so these are their own stages, with the queue's press and run shapes.
//
// **A review is of a branch** when its head is the branch's name and it was written in one of the
// repository's working trees or in main's own worktree of the branch: the rule main's history of
// the branch reads by (`main/local-branches/prepare.ts`).

export type BranchStage =
  | { kind: "unreviewed" }
  /** Review was pressed at the tip `pressedAt` ms since the epoch, and no review of it has
   * arrived. */
  | { kind: "agentWorking"; pressedAt: number; action: QueuePressAction }
  /** A review of the tip arrived and nobody has read into it. */
  | { kind: "ready"; review: RecentReview }
  | { kind: "reading"; review: RecentReview; read: number; total: number }
  /** Every file of the review of the tip is read. */
  | { kind: "reviewed"; review: RecentReview }
  /** The newest review read `since`, an older commit than the tip. */
  | { kind: "newCommits"; since: CommitSha };

export type BranchRow = {
  branch: LocalBranch;
  repo: LocalRepo;
  /** The reviews of the branch here, newest first. */
  reviews: readonly RecentReview[];
  stage: BranchStage;
};

/** The reviews of `branch` among `recents`, in the list's order (newest first). */
export function branchReviews(
  branch: LocalBranch,
  repo: LocalRepo,
  recents: readonly RecentReview[],
): RecentReview[] {
  const places = new Set([...repo.worktrees, branch.appWorktree]);
  return recents.filter(
    (review) =>
      review.summary !== null &&
      review.summary.head === branch.name &&
      places.has(review.summary.repoPath),
  );
}

/** The stage of `branch`. A press counts only at the tip it was made at, until a review of that
 * tip written since the press arrives, or the run it started ends and `AGENT_WORKING_MS` has
 * passed: a run still out is still the agent working. */
export function branchStage(
  branch: LocalBranch,
  reviews: readonly RecentReview[],
  press: QueuePress | null,
  run: QueueRun | null,
  now: number,
): BranchStage {
  const atTip = (review: RecentReview): boolean => review.summary?.reviewedHead === branch.tip;
  if (press !== null && press.head === branch.tip) {
    const arrived = reviews.find(
      (review) => atTip(review) && Date.parse(review.modified) >= press.at,
    );
    if (arrived !== undefined) {
      return arrivedStage(arrived);
    }
    // A press's time is taken before it starts the command, so a run started since is its own.
    const ownRun = run !== null && run.startedAt >= press.at ? run : null;
    const runOut = ownRun !== null && !ownRun.ended;
    const runEnded = ownRun !== null && ownRun.ended;
    if (runOut || (now - press.at < AGENT_WORKING_MS && !runEnded)) {
      return { kind: "agentWorking", pressedAt: press.at, action: press.action };
    }
  }
  const reviewOfTip = reviews.find((review) => atTip(review));
  if (reviewOfTip !== undefined) {
    return arrivedStage(reviewOfTip);
  }
  const since = reviews
    .map((review) => review.summary?.reviewedHead ?? null)
    .find((head) => head !== null);
  return since === undefined ? { kind: "unreviewed" } : { kind: "newCommits", since };
}

function arrivedStage(review: RecentReview): BranchStage {
  const progress = review.progress;
  if (progress === null || progress.read === 0) {
    return { kind: "ready", review };
  }
  if (progress.total > 0 && progress.read >= progress.total) {
    return { kind: "reviewed", review };
  }
  return { kind: "reading", review, read: progress.read, total: progress.total };
}

/** Every branch of `scan`, newest commit first, joined with its reviews and given its stage. */
export function branchRows(
  scan: LocalBranchesResponse,
  recents: readonly RecentReview[],
  pressOf: (branch: LocalBranch) => QueuePress | null,
  runOf: (branch: LocalBranch) => QueueRun | null,
  now: number,
): BranchRow[] {
  return scan.branches.flatMap((branch) => {
    const repo = scan.repos.find((found) => found.path === branch.repo);
    if (repo === undefined) {
      return [];
    }
    const reviews = branchReviews(branch, repo, recents);
    return [
      {
        branch,
        repo,
        reviews,
        stage: branchStage(branch, reviews, pressOf(branch), runOf(branch), now),
      },
    ];
  });
}
