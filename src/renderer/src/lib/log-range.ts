import type { BranchName, CommitSelection, LogEntry, LogRange } from "../../../shared/git";
import type { ReviewOrigin } from "../../../shared/review";
import type { BranchesState } from "./load-state";
import { brushFromSelection, reviewFullBrush, type BrushRange } from "./selection";

export type LogRangeSlice = {
  reviewOrigin: ReviewOrigin | null;
  head: BranchName | null;
  base: BranchName | null;
  branches: BranchesState | null;
};

export function logRangeFor(slice: LogRangeSlice): LogRange | null {
  if (slice.reviewOrigin !== null) {
    return { base: slice.reviewOrigin.base, head: slice.reviewOrigin.head };
  }
  if (slice.head === null) {
    return null;
  }
  if (slice.base !== null) {
    return { base: slice.base, head: slice.head };
  }
  const current =
    slice.branches !== null && slice.branches.phase === "loaded"
      ? slice.branches.list.currentBranch
      : null;
  return slice.head === current ? null : { base: null, head: slice.head };
}

export type BrushWalkSlice = {
  base: BranchName | null;
  commitSelection: CommitSelection | null;
};

export function brushAfterWalk(
  entries: LogEntry[],
  slice: BrushWalkSlice,
  land: boolean,
): BrushRange | null {
  if (entries.length === 0) {
    return null;
  }
  const whole = (): BrushRange | null =>
    slice.base === null ? { anchor: 0, focus: 0 } : reviewFullBrush(entries);
  if (land || slice.commitSelection === null) {
    return whole();
  }
  return brushFromSelection(entries, slice.commitSelection);
}

export function recoverReviewBrush(
  entries: LogEntry[],
  reviewSubrange: CommitSelection | null,
): { brush: BrushRange | null; reviewSubrange: CommitSelection | null } {
  if (reviewSubrange === null) {
    return { brush: reviewFullBrush(entries), reviewSubrange: null };
  }
  const brush = brushFromSelection(entries, reviewSubrange);
  return brush === null
    ? { brush: reviewFullBrush(entries), reviewSubrange: null }
    : { brush, reviewSubrange };
}
