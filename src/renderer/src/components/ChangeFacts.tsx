import type { ReactElement, ReactNode } from "react";
import { countLabel } from "../../../shared/plural";
import type { ReviewDrift } from "@/lib/review-drift";
import { shortSha } from "@/lib/refs";
import { cn } from "@/lib/utils";

export type ChangeCounts = { files: number; additions: number; deletions: number };

type ChangeStatsProps = {
  counts: ChangeCounts | null;
  children?: ReactNode;
  className?: string;
};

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

export function DriftLine({ drift }: { drift: ReviewDrift }): ReactElement {
  return (
    <p className="mt-2 flex flex-wrap items-center gap-x-1.5 text-sm text-text-muted">
      Written at
      <code className="font-mono text-xs text-foreground">{shortSha(drift.reviewedHead)}</code>
      <span className="-ml-1.5">;</span>
      the branch is now at
      <code className="font-mono text-xs text-foreground">{shortSha(drift.currentHead)}</code>
      {drift.since !== null && (
        <>
          <span className="-ml-1.5">,</span>
          {`${countLabel(drift.since, "commit")} later`}
        </>
      )}
    </p>
  );
}
