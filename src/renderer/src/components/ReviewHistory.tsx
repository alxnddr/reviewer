import type { ReactElement, ReactNode } from "react";
import { FolderOpen, Terminal } from "lucide-react";
import type { RecentReview } from "../../../shared/review-ipc";
import { LocalBranchPrompt } from "@/components/AgentPrompt";
import { GLYPH_COLUMN, RecentReviewLines } from "@/components/RecentReviewLines";
import { shortcut } from "@/lib/shortcuts";
import { cn } from "@/lib/utils";
import { useRecentReviewsStore } from "@/stores/recent-reviews";
import { useReviewStore } from "@/stores/review";

// The start tab's right column: the newest reviews of any kind, the way to every other one (the
// ⇧⌘R picker), and the two errands that are not about a pull request. A review appears here and
// nowhere else on the page; a pull request's row says what its newest review means through its
// stage.

/** How many reviews the column lists when nothing is searched: fewer above the reader's branches,
 * so their section starts on the first screen. */
const NEWEST_SHOWN = 7;
const NEWEST_SHOWN_ABOVE_BRANCHES = 5;

/** The rows past this many hide in a short window, so the two actions stay above the fold. */
const SHORT_WINDOW_SHOWN = 4;

type ReviewsColumnProps = {
  /** The reviews to list: every review, newest first, or a search's matches. */
  reviews: readonly RecentReview[];
  searching: boolean;
  now: Date;
  /** The reader's branches, drawn under the reviews and above the two doors, or null. */
  branches: ReactNode;
  /** Whether the branches section lists any, so the reviews make room for it. */
  branchesShown: boolean;
};

export function ReviewsColumn({
  reviews,
  searching,
  now,
  branches,
  branchesShown,
}: ReviewsColumnProps): ReactElement {
  const phase = useRecentReviewsStore((state) => state.phase);
  const truncated = useRecentReviewsStore((state) => state.truncated);
  const unreadable = useRecentReviewsStore((state) => state.unreadable);
  const dir = useRecentReviewsStore((state) => state.dir);
  const openPanel = useRecentReviewsStore((state) => state.openPanel);
  const openReviewByPath = useReviewStore((state) => state.openReviewByPath);

  const total = reviews.length + (searching ? 0 : truncated);
  const newest = branchesShown ? NEWEST_SHOWN_ABOVE_BRANCHES : NEWEST_SHOWN;
  const shown = searching ? reviews : reviews.slice(0, newest);

  return (
    <>
      <section aria-labelledby="reviews-heading">
        <ColumnHeading id="reviews-heading">Reviews</ColumnHeading>
        {phase === "loaded" && shown.length === 0 ? (
          <Empty searching={searching} unreadable={unreadable} dir={dir} />
        ) : (
          <div className="flex flex-col">
            {shown.map((review, index) => (
              <button
                key={review.path}
                data-start-row
                type="button"
                onClick={() => void openReviewByPath(review.path)}
                className={cn(
                  "-mx-2 flex rounded-md px-2 py-[3px] text-left outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring",
                  !searching && index >= SHORT_WINDOW_SHOWN && "[@media(max-height:620px)]:hidden",
                )}
              >
                <RecentReviewLines review={review} now={now} />
              </button>
            ))}
          </div>
        )}
        {phase !== "loaded" && <div className="min-h-24" />}
        {!searching && total > shown.length && (
          <button
            type="button"
            onClick={openPanel}
            className="mt-1.5 inline-flex items-center gap-1.5 rounded-sm text-xs text-text-faint outline-none hover:text-text-muted focus-visible:ring-2 focus-visible:ring-ring"
          >
            All {total} reviews
            <span className="text-2xs">{shortcut("recents.open").keys.join("")}</span>
          </button>
        )}
      </section>
      {branches}
      <QuietActions />
    </>
  );
}

/** A column's name, in the mock's register: 15px, semibold. */
export function ColumnHeading({ id, children }: { id: string; children: string }): ReactElement {
  return (
    <h2 id={id} className="text-title leading-6 font-semibold tracking-[-0.005em] text-foreground">
      {children}
    </h2>
  );
}

function Empty({
  searching,
  unreadable,
  dir,
}: {
  searching: boolean;
  unreadable: boolean;
  dir: string | null;
}): ReactElement {
  if (searching) {
    return <p className="py-2.5 text-base text-text-muted">No review matches.</p>;
  }
  return (
    <div className="py-2.5 text-base leading-relaxed text-text-muted">
      <p className="font-medium text-foreground">
        {unreadable ? "The reviews folder would not open." : "No reviews yet."}
      </p>
      {unreadable ? (
        <p>
          <span className="font-mono text-[0.95em]">{dir}</span> exists but could not be read.
        </p>
      ) : (
        <p>
          A review your agent writes opens here. Press Review on a pull request, or ask your agent
          to review a branch.
        </p>
      )}
    </div>
  );
}

/** A door: a row of the reviews' own grid, its icon in the glyph column. */
const QUIET_ACTION = cn(
  "-mx-2 grid w-[calc(100%+1rem)] items-center gap-x-2 rounded-md px-2 py-1.5 text-left text-sm leading-5 text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring",
  GLYPH_COLUMN,
);

/** The two errands that are not about a pull request, under a hairline. */
function QuietActions(): ReactElement {
  const openRepository = useReviewStore((state) => state.openRepository);
  return (
    <div className="mt-3 flex flex-col border-t border-border pt-2.5">
      <LocalBranchPrompt className={QUIET_ACTION}>
        <Terminal aria-hidden="true" className="size-[15px]" />
        Review a local branch…
      </LocalBranchPrompt>
      <button type="button" onClick={() => void openRepository()} className={QUIET_ACTION}>
        <FolderOpen aria-hidden="true" className="size-[15px]" />
        Open a repository…
        <span className="text-2xs text-text-faint">{shortcut("repo.open").keys.join("")}</span>
      </button>
    </div>
  );
}
