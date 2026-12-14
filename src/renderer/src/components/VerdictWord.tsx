import type { ReactElement } from "react";
import type { ReviewVerdict } from "../../../shared/review";
import { cn } from "@/lib/utils";

// The author's claim about whether the change should land, as a coloured word wherever a review
// is met: the start tab's rows, the review picker and the Summary's verdict block. A word and not
// a tinted chip, so a column of them stays quiet; the three inks are the diff's green, the drift
// amber and the deletion red.

export function VerdictWord({
  verdict,
  className,
}: {
  verdict: ReviewVerdict;
  className?: string;
}): ReactElement {
  return (
    <span className={cn("shrink-0 text-xs font-medium", verdictInk(verdict), className)}>
      {verdictWord(verdict)}
    </span>
  );
}

function verdictInk(verdict: ReviewVerdict): string {
  switch (verdict) {
    case "ready":
      return "text-diff-add-fg";
    case "caution":
      return "text-warning";
    case "blocked":
      return "text-diff-del-fg";
  }
}

function verdictWord(verdict: ReviewVerdict): string {
  switch (verdict) {
    case "ready":
      return "Ready";
    case "caution":
      return "Caution";
    case "blocked":
      return "Blocked";
  }
}
