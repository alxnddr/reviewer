import type { CommitSha } from "./git";
import type { LocalBranch, LocalBranchesResponse, LocalRepo } from "./local-branches-ipc";
import type { RecentReview } from "./review-ipc";
import {
  AGENT_WORKING_MS,
  type PressMoment,
  type QueuePressAction,
  type RowPresses,
} from "./review-queue";

export type BranchStage =
  | { kind: "unreviewed" }
  | { kind: "agentWorking"; pressedAt: number; action: QueuePressAction }
  | { kind: "ready"; review: RecentReview }
  | { kind: "reading"; review: RecentReview; read: number; total: number }
  | { kind: "reviewed"; review: RecentReview }
  | { kind: "newCommits"; since: CommitSha };

export type BranchRow = {
  branch: LocalBranch;
  repo: LocalRepo;
  reviews: readonly RecentReview[];
  stage: BranchStage;
};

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

export function branchStage(
  branch: LocalBranch,
  reviews: readonly RecentReview[],
  moment: PressMoment,
): BranchStage {
  const { press, run, now } = moment;
  const atTip = (review: RecentReview): boolean => review.summary?.reviewedHead === branch.tip;
  if (press !== null && press.head === branch.tip) {
    const arrived = reviews.find(
      (review) => atTip(review) && Date.parse(review.modified) >= press.at,
    );
    if (arrived !== undefined) {
      return arrivedStage(arrived);
    }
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

export function branchRows(
  scan: LocalBranchesResponse,
  recents: readonly RecentReview[],
  presses: RowPresses<LocalBranch>,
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
        stage: branchStage(branch, reviews, {
          press: presses.pressOf(branch),
          run: presses.runOf(branch),
          now: presses.now,
        }),
      },
    ];
  });
}
