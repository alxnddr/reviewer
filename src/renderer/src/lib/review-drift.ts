import type { CommitSha } from "../../../shared/git";
import type { ReviewDiff } from "../../../shared/review";
import type { LogState } from "./load-state";
import { headShaOf } from "./session-projection";

export type ReviewDrift = {
  reviewedHead: CommitSha;
  currentHead: CommitSha;
  since: number | null;
};

export type ReviewDriftInput = {
  reviewedHead: CommitSha | null;
  reviewDiff: ReviewDiff | null;
  log: LogState | null;
};

export function reviewDrift({
  reviewedHead,
  reviewDiff,
  log,
}: ReviewDriftInput): ReviewDrift | null {
  if (reviewedHead === null || reviewDiff === null || reviewDiff.kind !== "refs") {
    return null;
  }
  const currentHead = headShaOf(log);
  if (currentHead === null || currentHead === reviewedHead) {
    return null;
  }
  return { reviewedHead, currentHead, since: commitsSince(reviewedHead, log) };
}

function commitsSince(reviewedHead: CommitSha, log: LogState | null): number | null {
  if (log === null || log.phase !== "loaded") {
    return null;
  }
  let ahead = 0;
  for (const entry of log.entries) {
    if (entry.kind !== "commit") {
      continue;
    }
    if (entry.commit.sha === reviewedHead) {
      return ahead;
    }
    ahead += 1;
  }
  return null;
}
