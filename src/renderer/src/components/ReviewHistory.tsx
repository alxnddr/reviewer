import type { ReactElement } from "react";
import { FolderOpen, Terminal } from "lucide-react";
import type { RecentReview } from "../../../shared/review-ipc";
import { LocalBranchPrompt } from "@/components/AgentPrompt";
import { RecentReviewLines } from "@/components/RecentReviewLines";
import { shortcut } from "@/lib/shortcuts";
import { cn } from "@/lib/utils";
import { useRecentReviewsStore } from "@/stores/recent-reviews";
import { useReviewStore } from "@/stores/review";

// The start tab's right column: the newest reviews of any kind, the way to every other one (the
// ⇧⌘R picker), and the two errands that are not about a pull request. A review appears here and
// nowhere else on the page; a pull request's row says what its newest review means through its
// stage.

/** How many reviews the column lists when nothing is searched. */
const NEWEST_SHOWN = 7;

/** The rows past this many hide in a short window, so the two actions stay above the fold. */
const SHORT_WINDOW_SHOWN = 4;

type ReviewsColumnProps = {
  /** The reviews to list: every review, newest first, or a search's matches. */
  reviews: readonly RecentReview[];
  searching: boolean;
  now: Date;
};

export function ReviewsColumn({ reviews, searching, now }: ReviewsColumnProps): ReactElement {
  const phase = useRecentReviewsStore((state) => state.phase);
  const truncated = useRecentReviewsStore((state) => state.truncated);
  const unreadable = useRecentReviewsStore((state) => state.unreadable);
  const dir = useRecentReviewsStore((state) => state.dir);
  const openPanel = useRecentReviewsStore((state) => state.openPanel);
  const openReviewByPath = useReviewStore((state) => state.openReviewByPath);

  const total = reviews.length + (searching ? 0 : truncated);
  const shown = searching ? reviews : reviews.slice(0, NEWEST_SHOWN);

  return (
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
                "-mx-2.5 flex flex-col gap-0.5 rounded-lg px-2.5 py-[7px] text-left outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring",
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
          <span className="text-[11px]">{shortcut("recents.open").keys.join("")}</span>
        </button>
      )}
      <QuietActions />
    </section>
  );
}

/** A column's name, in the mock's register: 15px, semibold. */
export function ColumnHeading({ id, children }: { id: string; children: string }): ReactElement {
  return (
    <h2 id={id} className="text-[15px] leading-6 font-semibold tracking-[-0.005em] text-foreground">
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
    return <p className="py-2.5 text-[13.5px] text-text-muted">No review matches.</p>;
  }
  return (
    <div className="py-2.5 text-[13.5px] leading-relaxed text-text-muted">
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

const QUIET_ACTION =
  "flex w-full items-center gap-2 rounded-sm py-[5px] text-left text-[12.5px] text-text-muted outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring";

/** The two errands that are not about a pull request, under a hairline. */
function QuietActions(): ReactElement {
  const openRepository = useReviewStore((state) => state.openRepository);
  return (
    <div className="mt-3.5 flex flex-col gap-0.5 border-t border-border pt-3">
      <LocalBranchPrompt className={QUIET_ACTION}>
        <Terminal aria-hidden="true" className="size-[15px] shrink-0" />
        Review a local branch…
      </LocalBranchPrompt>
      <button type="button" onClick={() => void openRepository()} className={QUIET_ACTION}>
        <FolderOpen aria-hidden="true" className="size-[15px] shrink-0" />
        Open a repository…
        <span className="ml-auto text-[11px] text-text-faint">
          {shortcut("repo.open").keys.join("")}
        </span>
      </button>
    </div>
  );
}
