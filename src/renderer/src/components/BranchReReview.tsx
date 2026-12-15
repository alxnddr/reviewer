import { useEffect, type ReactElement } from "react";
import { branchReviews, branchStage, type BranchRow } from "../../../shared/local-branches";
import { localBranchKey, type LocalBranchesResponse } from "../../../shared/local-branches-ipc";
import { BranchButtonView, BranchOutcomeView, useBranchPress } from "@/components/BranchButton";
import { useCoarseNow } from "@/lib/use-coarse-now";
import { runForTarget, runIsOut, useAgentCommandStore } from "@/stores/agent-command";
import { useLocalBranchesStore } from "@/stores/local-branches";
import { useRecentReviewsStore } from "@/stores/recent-reviews";
import { selectActiveSlice, useReviewStore } from "@/stores/review";
import { useReviewQueueStore } from "@/stores/review-queue";

type Checkout = Pick<BranchRow, "branch" | "repo">;

function checkoutBranch(
  scan: LocalBranchesResponse,
  repoPath: string,
  name: string,
): Checkout | null {
  const branch = scan.branches.find(
    (candidate) =>
      candidate.name === name &&
      (candidate.appWorktree === repoPath ||
        scan.repos.some(
          (repo) => repo.path === candidate.repo && repo.worktrees.includes(repoPath),
        )),
  );
  const repo = scan.repos.find((candidate) => candidate.path === branch?.repo);
  return branch === undefined || repo === undefined ? null : { branch, repo };
}

export function BranchReReview(): ReactElement | null {
  const now = useCoarseNow();
  const repoPath = useReviewStore((state) => selectActiveSlice(state)?.repo.path ?? null);
  const name = useReviewStore((state) => selectActiveSlice(state)?.reviewOrigin?.head ?? null);
  const scan = useLocalBranchesStore((state) => state.scan);
  const outcomes = useLocalBranchesStore((state) => state.outcomes);
  const recents = useRecentReviewsStore((state) => state.reviews);
  const presses = useReviewQueueStore((state) => state.presses);
  const runs = useAgentCommandStore((state) => state.runs);
  const press = useBranchPress();
  useEffect(() => {
    void useLocalBranchesStore.getState().load();
  }, []);
  if (scan.phase !== "loaded" || repoPath === null || name === null) {
    return null;
  }
  const found = checkoutBranch(scan.value, repoPath, name);
  if (found === null) {
    return null;
  }
  const { branch, repo } = found;
  const key = localBranchKey(branch.repo, branch.name);
  const reviews = branchReviews(branch, repo, recents);
  const target = { kind: "branch", repo: branch.repo, branch: branch.name } as const;
  const run = runForTarget(runs, target);
  const stage = branchStage(branch, reviews, {
    press: presses[key] ?? null,
    run: run === null ? null : { startedAt: Date.parse(run.startedAt), ended: !runIsOut(run) },
    now: now.getTime(),
  });
  if (stage.kind === "unreviewed" || stage.kind === "reviewed") {
    return null;
  }
  const row: BranchRow = { branch, repo, reviews, stage };
  const outcome = outcomes[key] ?? null;
  return (
    <div className="mt-2">
      <BranchButtonView
        row={row}
        outcome={outcome}
        onPress={(action, focus) => void press(row, action, focus)}
      />
      <BranchOutcomeView outcome={outcome} target={target} />
    </div>
  );
}
