import type { ReactElement } from "react";
import { FileWarning } from "lucide-react";
import type { RecentReview, RecentReviewSummary } from "../../../shared/review-ipc";
import type { ReviewProgressSummary } from "../../../shared/review-progress";
import { countLabel } from "../../../shared/plural";
import { VerdictGlyph, verdictWord } from "@/components/StatusGlyph";
import { pullRequestNumber } from "@/lib/pull-request-names";
import { recentTitle } from "@/lib/recent-reviews";
import { shortRef } from "@/lib/refs";
import { absoluteTime, shortAge } from "@/lib/relative-time";
import { UNDER_ARCHIVE } from "@/components/Archive";
import { cn } from "@/lib/utils";

// One review, two lines beside its verdict's glyph: its title and age, then where it is from and
// how many findings it has. How far the reader got is the title's weight. Shared by the start
// tab's Reviews column and the ⇧⌘R picker, whose row containers differ in every way and whose
// content must not.

type RecentReviewLinesProps = {
  review: RecentReview;
  /** Coarse clock, passed in rather than read, so a list of rows re-ages in one tick. */
  now: Date;
  /** The row carries the archive action, which shows over the age. */
  archivable?: boolean;
  /** An archived row: its age gives way to the room the row's Unarchive takes. */
  archived?: boolean;
};

/** The glyph column's width; a row with no verdict keeps it, so titles line up. */
export const GLYPH_COLUMN = "grid-cols-[16px_minmax(0,1fr)_auto]";

export function RecentReviewLines({
  review,
  now,
  archivable = false,
  archived = false,
}: RecentReviewLinesProps): ReactElement {
  const summary = review.summary;
  return (
    <span className={cn("grid w-full min-w-0 items-center gap-x-2 gap-y-0.5", GLYPH_COLUMN)}>
      <span className="flex h-5 items-center">
        {summary === null ? (
          <FileWarning aria-hidden="true" className="size-3.5 text-text-faint" />
        ) : (
          summary.verdict !== null && (
            <VerdictGlyph verdict={summary.verdict} title={verdictWord(summary.verdict)} />
          )
        )}
      </span>
      <span
        data-read={review.progress !== null && review.progress.read > 0 ? "" : undefined}
        className={cn("truncate text-sm leading-5", titleInk(review.progress))}
      >
        {recentTitle(review)}
      </span>
      {archived ? (
        <span className="w-14" />
      ) : (
        <span
          className={cn("text-xs text-text-faint tabular-nums", archivable && UNDER_ARCHIVE)}
          title={absoluteTime(review.modified)}
        >
          {shortAge(review.modified, now)}
        </span>
      )}
      <span className="col-span-2 col-start-2 flex min-w-0 gap-x-3 text-xs leading-4 text-muted-foreground">
        {summary === null ? (
          "Not a readable review"
        ) : (
          <>
            <Where summary={summary} />
            {summary.comments > 0 && (
              <span className="shrink-0 text-text-faint">
                {countLabel(summary.comments, "finding")}
              </span>
            )}
          </>
        )}
      </span>
    </span>
  );
}

/** Unread is bold, started is plain, read through is muted. Started means a file marked read: the
 * progress store records nothing for a review only opened. */
function titleInk(progress: ReviewProgressSummary | null): string {
  if (progress === null || progress.read === 0) {
    return "font-semibold text-foreground";
  }
  return progress.read >= progress.total ? "text-muted-foreground" : "text-foreground";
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
    <span className="flex min-w-0 gap-x-1.5">
      <span className="min-w-0 truncate">{summary.repoName}</span>
      <span className="min-w-0 truncate font-mono">
        {shortRef(summary.base)}…{shortRef(summary.head)}
      </span>
    </span>
  );
}
