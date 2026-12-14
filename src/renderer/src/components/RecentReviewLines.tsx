import type { ReactElement } from "react";
import { FileWarning } from "lucide-react";
import type { RecentReview, RecentReviewSummary } from "../../../shared/review-ipc";
import { ReadRing } from "@/components/ReadRing";
import { VerdictWord } from "@/components/VerdictChip";
import { pullRequestNumber } from "@/lib/pull-request-names";
import { recentTitle } from "@/lib/recent-reviews";
import { shortRef } from "@/lib/refs";
import { absoluteTime, shortAge } from "@/lib/relative-time";

// One review, two lines: its title, then its verdict, where it is from, how far the reader got
// and its age. Shared by the start tab's Reviews column and the ⇧⌘R picker, whose row containers
// differ in every way and whose content must not.

type RecentReviewLinesProps = {
  review: RecentReview;
  /** Coarse clock, passed in rather than read, so a list of rows re-ages in one tick. */
  now: Date;
};

export function RecentReviewLines({ review, now }: RecentReviewLinesProps): ReactElement {
  const summary = review.summary;
  const progress = review.progress;
  const started = progress !== null && progress.read > 0 && progress.read < progress.total;
  return (
    <>
      <span className="block w-full min-w-0 truncate text-[13.5px] text-foreground">
        {recentTitle(review)}
      </span>
      <span className="flex w-full min-w-0 items-center gap-2 text-xs text-text-faint">
        {summary === null ? (
          <span className="flex items-center gap-1.5">
            <FileWarning aria-hidden="true" className="size-3.5 shrink-0" />
            Not a readable review
          </span>
        ) : (
          <>
            {summary.verdict !== null && <VerdictWord verdict={summary.verdict} />}
            <Where summary={summary} />
          </>
        )}
        <span className="ml-auto flex shrink-0 items-center gap-2 tabular-nums">
          {started && (
            <span title="Where you left off">
              <ReadRing tally={{ read: progress.read, total: progress.total }} />
            </span>
          )}
          <span title={absoluteTime(review.modified)}>{shortAge(review.modified, now)}</span>
        </span>
      </span>
    </>
  );
}

/** Where the review is from: the pull request, or the repository and its range. The number never
 * gives way; the repository does. */
function Where({ summary }: { summary: RecentReviewSummary }): ReactElement {
  if (summary.pr !== null) {
    return (
      <span className="flex min-w-0">
        <span className="min-w-0 truncate">{`${summary.pr.owner}/${summary.pr.repo}`}</span>
        <span className="shrink-0">&nbsp;{pullRequestNumber(summary.pr)}</span>
      </span>
    );
  }
  return (
    <span className="min-w-0 truncate">
      {summary.repoName}&nbsp;&nbsp;{shortRef(summary.base)}…{shortRef(summary.head)}
    </span>
  );
}
