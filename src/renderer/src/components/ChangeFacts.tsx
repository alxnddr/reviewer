import type { ReactElement, ReactNode } from "react";
import { countLabel } from "../../../shared/plural";
import type { ReviewDrift } from "@/lib/review-drift";
import { shortSha } from "@/lib/refs";
import { cn } from "@/lib/utils";

// The two facts both document pages state under their title, drawn by one module so the Summary
// and the Guide cannot word or count them differently: the shape of the change (`ChangeStats`),
// and that the branch has moved since the review was written (`DriftLine`).

/** The shape of the change: changed files, and changed lines per side. */
export type ChangeCounts = { files: number; additions: number; deletions: number };

type ChangeStatsProps = {
  /** Null until the diff has loaded: the numbers are absent rather than stale or zero. */
  counts: ChangeCounts | null;
  /** Drawn at the row's far end — the Summary's two doors. */
  children?: ReactNode;
  className?: string;
};

/** The one fact row under the title — the shape of the change at a glance. Every number is
 * measured against the diff on screen, and absent until there is one rather than showing a stale
 * or zero count.
 *
 * Two items, where there were six. The row is read left to right in one pass, so what made it
 * crowded was never the width — it was having to step over five `·` to find the one number you
 * came for. Two of the six were said twice on the same screen (the layer count *is* the
 * numbered sections of the Guide; the comment count is permanently in the rail), and two more
 * were the same eleven files counted twice, once alone and once as a denominator.
 *
 * Just the file count, never the read tally: the rail's foot carries "3 of 11 files read"
 * permanently, and growing this slot into the same sentence mid-review put the number on the
 * page twice and changed the headline's shape under the reader as they worked. Layer coverage is
 * not here either — a figure about how well the review was *authored*, read by someone about to
 * do the reading; the rail states it beside the layers, and the "Not covered" chapter says it in
 * a form the reader can open.
 *
 * The items are parted by space alone, not by a `·` between them: the reader called the
 * interpunct a mark of weak UI — a separator that exists because the layout did not do the
 * separating — and with two short items a gap says it. Don't put one back here or in the drift
 * line below. */
export function ChangeStats({ counts, children, className }: ChangeStatsProps): ReactElement {
  return (
    <div className={cn("flex flex-wrap items-center gap-x-4 gap-y-2", className)}>
      {counts !== null && (
        <>
          <span className="text-sm text-text-muted tabular-nums">
            {countLabel(counts.files, "file")}
          </span>
          <span className="text-sm tabular-nums">
            <span className="text-diff-add-fg">+{counts.additions}</span>{" "}
            <span className="text-diff-del-fg">−{counts.deletions}</span>
          </span>
        </>
      )}
      {children !== undefined && (
        <span className="ml-auto flex flex-wrap items-center gap-2">{children}</span>
      )}
    </div>
  );
}

/** The branch has moved since this was written. A line of its own rather than two more items in
 * the row above — that row was cut on purpose, and this is a sentence about *when* the review is
 * from, not a measurement of the change. A page draws it only when the two shas differ, so a
 * review read the hour it was written says nothing at all, and gives way to the pull request
 * block's moved callout when GitHub has said where the pull request's head is. A sentence,
 * punctuated as one, rather than three fragments strung on `·`. */
export function DriftLine({ drift }: { drift: ReviewDrift }): ReactElement {
  return (
    <p className="mt-2 flex flex-wrap items-center gap-x-1.5 text-sm text-text-muted">
      Written at
      <code className="font-mono text-xs text-foreground">{shortSha(drift.reviewedHead)}</code>
      <span className="-ml-1.5">;</span>
      the branch is now at
      <code className="font-mono text-xs text-foreground">{shortSha(drift.currentHead)}</code>
      {/* Absent rather than zero when the reviewed commit is not in this walk at all — a rebase
          or a force-push — because "0 commits since" would be a claim the log cannot make. */}
      {drift.since !== null && (
        <>
          <span className="-ml-1.5">,</span>
          {`${countLabel(drift.since, "commit")} later`}
        </>
      )}
    </p>
  );
}
