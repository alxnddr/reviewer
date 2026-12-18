import { useState, type KeyboardEvent, type ReactElement } from "react";
import { History } from "lucide-react";
import type { RecentReview } from "../../../shared/review-ipc";
import { countLabel } from "../../../shared/plural";
import { RecentReviewLines } from "@/components/RecentReviewLines";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useReviewStore } from "@/stores/review";

type PastReviewsProps = {
  heading: string;
  reviews: readonly RecentReview[];
  now: Date;
};

export function PastReviews({ heading, reviews, now }: PastReviewsProps): ReactElement | null {
  const [open, setOpen] = useState(false);
  const openReviewByPath = useReviewStore((state) => state.openReviewByPath);
  if (reviews.length === 0) {
    return null;
  }
  const label = countLabel(reviews.length, "review");
  const openReview = (path: string): void => {
    setOpen(false);
    void openReviewByPath(path);
  };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        aria-label={label}
        className="inline-flex shrink-0 items-center rounded-sm text-text-muted outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring data-popup-open:text-foreground"
      >
        <span className="@max-[16rem]:hidden">{label}</span>
        <span className="inline-flex items-center gap-0.5 @min-[16rem]:hidden">
          <History aria-hidden="true" className="size-3" />
          {reviews.length}
        </span>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-80 p-1.5">
        <p className="px-2 pt-1 pb-1.5 text-xs text-text-muted">{heading}</p>
        <div onKeyDown={moveFocus} className="flex max-h-88 flex-col overflow-y-auto">
          {reviews.map((review) => (
            <button
              key={review.path}
              data-past-review
              type="button"
              onClick={() => openReview(review.path)}
              className="flex w-full rounded-md px-2 py-[3px] text-left outline-none hover:bg-muted focus-visible:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
            >
              <RecentReviewLines review={review} now={now} range />
            </button>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  );
}

function focusStep(key: string, count: number): number | null {
  switch (key) {
    case "ArrowDown":
      return 1;
    case "ArrowUp":
      return -1;
    case "Home":
      return -count;
    case "End":
      return count;
    default:
      return null;
  }
}

function moveFocus(event: KeyboardEvent<HTMLDivElement>): void {
  const rows = [...event.currentTarget.querySelectorAll<HTMLElement>("[data-past-review]")];
  const step = focusStep(event.key, rows.length);
  if (step === null) {
    return;
  }
  event.preventDefault();
  const at = rows.findIndex((row) => row === document.activeElement);
  const next = Math.min(Math.max(at + step, 0), rows.length - 1);
  rows[next]?.focus();
}
