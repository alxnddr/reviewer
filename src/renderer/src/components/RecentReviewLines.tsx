import type { ReactElement } from "react";
import { FileWarning, Layers, MessageSquare, PackageCheck } from "lucide-react";
import type { RecentReview, RecentReviewSummary } from "../../../shared/review-ipc";
import { ReadRing } from "@/components/ReadRing";
import { VerdictChip } from "@/components/VerdictChip";
import { pendingDraftsBadge, pullRequestNumber } from "@/lib/pull-request-names";
import { recentRange, recentSubject, recentTitle, showsRange } from "@/lib/recent-reviews";
import { absoluteTime, shortAge } from "@/lib/relative-time";
import { cn } from "@/lib/utils";

// One review, two lines: what the change is, then which change it is. Line one is read, line
// two is checked — the same division the commit rows in the rail make.
//
// It lives on its own because three places list reviews and they must not drift: the recents
// picker (⇧⌘R), where rows are options in a virtualized listbox, the start screen's history,
// where each row is a button in a flow-laid document, and the start screen's queue, where a
// pull request's reviews sit under it. Those differ in every way a row *container* can differ
// (height, positioning, role, what the keyboard does) and not at all in what a row says. So the
// container stays with each list and the content is here.
//
// Under its pull request a review's subject is the one thing that changes (`subject`): the row
// above already names the pull request, so line two names how much of it the review read instead,
// in words, and names nothing for a review of the whole of it.

/** The badges a row carries after its range, all of them conditional and none of them
 * decoration: a count the reader is choosing between reviews by, or a fact that predicts what
 * clicking will do. */
function Meta({ icon, children }: { icon: ReactElement; children: number }): ReactElement {
  return (
    <span className="flex shrink-0 items-center gap-1 tabular-nums">
      {icon}
      {children}
    </span>
  );
}

type RecentReviewLinesProps = {
  review: RecentReview;
  /** Coarse clock, passed in rather than read, so a list of rows re-ages in one tick. */
  now: Date;
  /** What line two says the review is of, in place of its repository or pull request: given for
   * a review drawn under its pull request, null there to say nothing. Absent everywhere else. */
  subject?: string | null;
};

export function RecentReviewLines({ review, now, subject }: RecentReviewLinesProps): ReactElement {
  const summary = review.summary;
  return (
    <>
      <span className="flex w-full min-w-0 items-baseline gap-3">
        <span className="min-w-0 flex-1 truncate text-sm text-foreground">
          {recentTitle(review)}
        </span>
        {/* The age, right-aligned into its own column, with the date behind it on hover: "3d"
            is what a list is scanned by and the wrong answer to "which day was that". */}
        <span
          className="shrink-0 text-xs tabular-nums text-text-faint"
          title={absoluteTime(review.modified)}
        >
          {shortAge(review.modified, now)}
        </span>
      </span>
      <span className="flex w-full min-w-0 items-center gap-2 text-xs text-text-muted">
        {summary === null ? (
          <span className="flex items-center gap-1.5 text-text-faint">
            <FileWarning aria-hidden="true" className="size-3.5 shrink-0" />
            Not a readable review
          </span>
        ) : (
          <>
            {/* The author's verdict leads the metadata line, ahead of the repo. Not line
                one: the title is what the list is scanned by and a chip there would move
                its truncation point on every row that carries one. Here it is the first
                thing on a line the eye already sweeps left to right, and it is the fact a
                reader choosing between four waiting reviews is choosing on. */}
            {summary.verdict !== null && <VerdictChip verdict={summary.verdict} />}
            {subject === undefined ? (
              <Subject summary={summary} />
            ) : (
              subject !== null && <span className="min-w-0 truncate">{subject}</span>
            )}
            {/* Absent when the line above already *is* the range — an untitled review would
                otherwise print its endpoints twice, once as its name and once as its
                subtitle. */}
            {showsRange(review) && (
              <>
                <span aria-hidden="true" className="text-text-faint">
                  ·
                </span>
                <span className="min-w-0 truncate font-mono">{recentRange(summary)}</span>
              </>
            )}
            {summary.comments > 0 && (
              <Meta icon={<MessageSquare aria-hidden="true" className="size-3 shrink-0" />}>
                {summary.comments}
              </Meta>
            )}
            {summary.layers > 0 && (
              <Meta icon={<Layers aria-hidden="true" className="size-3 shrink-0" />}>
                {summary.layers}
              </Meta>
            )}
            {/* Two badges, each earning its place by predicting something. This one predicts
                what the reader owes: drafts left pending on GitHub, which nobody else sees
                until they are submitted there. It leads because it is the one a reader acts
                on; it costs no network, being read from the app's own progress record. */}
            {summary.pending > 0 && (
              <span
                title="Drafts only you can see. Submit them on GitHub."
                className="ml-auto flex shrink-0 items-center gap-1 rounded-full bg-warning/15 px-1.5 py-0.5 text-[11px] text-foreground"
              >
                {pendingDraftsBadge(summary.pending)}
              </span>
            )}
            {/* This one predicts the click: a refs-only review of a repo that has since moved
                will not open, and this is the artifact that opens anywhere. */}
            {summary.portable && (
              <span
                title="Carries its own diff — opens without the repo"
                className={cn(
                  "flex shrink-0 items-center gap-1 rounded-full bg-foreground/8 px-1.5 py-0.5 text-[11px] text-text-muted dark:bg-foreground/12",
                  summary.pending === 0 && "ml-auto",
                )}
              >
                <PackageCheck aria-hidden="true" className="size-3" />
                self-contained
              </span>
            )}
            <Progress
              progress={review.progress}
              pushed={!summary.portable && summary.pending === 0}
            />
          </>
        )}
      </span>
    </>
  );
}

/** What line two says a listed review is of. A repository name keeps its width and lets the range
 * after it truncate. A pull request has no range after it, so its repository is what gives way to
 * the badges, and the number after it never does: it is the part that tells two rows of one
 * repository apart. */
function Subject({ summary }: { summary: RecentReviewSummary }): ReactElement {
  return summary.pr === null ? (
    <span className="shrink-0 font-medium text-text-muted">{summary.repoName}</span>
  ) : (
    <span className="flex min-w-0 font-medium text-text-muted" title={recentSubject(summary)}>
      <span className="min-w-0 truncate">{`${summary.pr.owner}/${summary.pr.repo}`}</span>
      <span className="shrink-0">&nbsp;{pullRequestNumber(summary.pr)}</span>
    </span>
  );
}

/** How far into this review its reader got, on the end of the metadata line — the counts and
 * the same ring the rail and the chapter bands use, so "how far through" looks the same
 * everywhere in the app and only the set it is counting changes.
 *
 * Nothing at all for a review nobody has started, which is the common case and the reason
 * this reads as a *resume* mark rather than a status column: a row that carries one is a row
 * with something to come back to.
 *
 * The counts are printed, never a lone percentage. This denominator is the file count from
 * the last time the reader marked something, not from the diff as it stands now — main has no
 * diff in hand while listing a directory — so "12/30" is the honest shape of a remembered
 * answer in a way "40%" is not. */
function Progress({
  progress,
  pushed,
}: {
  progress: RecentReview["progress"];
  /** Whether this has to do the `ml-auto` itself, because no badge came before it to push the
   * group to the end of the line. */
  pushed: boolean;
}): ReactElement | null {
  if (progress === null) {
    return null;
  }
  const done = progress.total > 0 && progress.read >= progress.total;
  return (
    <span
      title={done ? "You finished this review" : "Where you left off"}
      className={cn(
        "flex shrink-0 items-center gap-1.5 tabular-nums text-text-muted",
        pushed && "ml-auto",
      )}
    >
      <ReadRing tally={{ read: progress.read, total: progress.total }} />
      {/* A total of zero means marks were made against a diff whose size was never
          recorded — an older record, or one written before the diff finished loading. The
          count alone is still true and still useful; a "12/0" would not be. */}
      {progress.total === 0 ? `${progress.read} read` : `${progress.read}/${progress.total}`}
    </span>
  );
}
