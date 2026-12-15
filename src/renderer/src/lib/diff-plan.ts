import { assertNever } from "../../../shared/assert";
import type { BranchName, CommitSelection, DiffSelection, GitFailure } from "../../../shared/git";
import type { ReviewDiff, ReviewOrigin } from "../../../shared/review";
import type { LogState } from "./load-state";
import { isFullBrush, selectionFromBrush, type BrushRange } from "./selection";

export type DiffPlan =
  | { kind: "selection"; selection: DiffSelection }
  | { kind: "frozenPatch"; patch: string }
  | { kind: "blocked"; failure: GitFailure }
  | { kind: "nothing" };

export type DiffPlanSlice = {
  reviewOrigin: ReviewOrigin | null;
  reviewSubrange: CommitSelection | null;
  reviewDiff: ReviewDiff | null;
  log: LogState | null;
  head: BranchName | null;
  base: BranchName | null;
  brush: BrushRange | null;
};

export function planDiff(slice: DiffPlanSlice): DiffPlan {
  if (slice.reviewOrigin !== null) {
    return reviewPlan(slice);
  }
  if (slice.log === null || slice.log.phase === "loading") {
    return { kind: "nothing" };
  }
  if (slice.log.phase === "failed") {
    return { kind: "blocked", failure: slice.log.failure };
  }
  const { entries } = slice.log;
  const { base, head, brush } = slice;
  if (
    base !== null &&
    head !== null &&
    (entries.length === 0 || (brush !== null && isFullBrush(entries, brush)))
  ) {
    return { kind: "selection", selection: { kind: "branches", base, head } };
  }
  const selection = brush === null ? null : selectionFromBrush(entries, brush);
  return selection === null ? { kind: "nothing" } : { kind: "selection", selection };
}

function reviewPlan(slice: DiffPlanSlice): DiffPlan {
  const diff = slice.reviewDiff;
  if (slice.reviewSubrange !== null) {
    return { kind: "selection", selection: slice.reviewSubrange };
  }
  if (diff === null) {
    return { kind: "nothing" };
  }
  return diff.kind === "frozenPatch"
    ? { kind: "frozenPatch", patch: diff.patch }
    : { kind: "selection", selection: { kind: "reviewRefs", base: diff.base, head: diff.head } };
}

export function sameSelection(a: DiffSelection | null, b: DiffSelection | null): boolean {
  if (a === null || b === null) {
    return a === b;
  }
  switch (a.kind) {
    case "branches":
      return b.kind === "branches" && a.base === b.base && a.head === b.head;
    case "reviewRefs":
      return b.kind === "reviewRefs" && a.base === b.base && a.head === b.head;
    case "commitRange":
      return b.kind === "commitRange" && a.first === b.first && a.last === b.last;
    case "commitRangeWithUncommitted":
      return b.kind === "commitRangeWithUncommitted" && a.first === b.first;
    case "uncommitted":
      return b.kind === "uncommitted";
    default:
      return assertNever(a);
  }
}
