import type { ReactElement } from "react";
import type { ReviewVerdict } from "../../../shared/review";
import { cn } from "@/lib/utils";
import { PILL } from "@/components/ui/pill";

// The author's claim about whether the change should land, drawn the same way in the two
// places a review is met: in the Summary page's verdict block, and on a picker row before the
// review is opened at all. One module for the same reason `CommentMeta` is one — a reader picks a
// review off the recents list by its verdict and then sees the same word at the top of the
// Summary, and a chip that changed shape between those two would read as a different claim.
//
// Three tones out of the ramp the app already has, no new token (`design/README.md` is
// emphatic that the palette is hand-maintained, and one chip does not earn a hue): the diff's
// own green is the app's affirmative ink wherever it is not counting lines — the copied tick
// on the prompt button, the onboarding checklist — `--warning` is what drift is drawn in, and
// `--destructive` is what it reserves for the thing you cannot walk back.
//
// The word is printed as the author wrote it, lower case, exactly like `SeverityPill`: both
// are a value out of a closed enum in the artifact, and title-casing one would turn the
// author's word into the app's. The chapter chips beside it (`Skim`, `Outdated`) are
// capitalised because those *are* the app's words about a layer.

/** Verdict → its tone. A `switch` with no `default`, so a fourth verdict added to the enum is
 * a compile error here rather than an unstyled chip nobody notices (the closed-union rule,
 * `CLAUDE.md`). */
function verdictTone(verdict: ReviewVerdict): string {
  switch (verdict) {
    case "ready":
      return "bg-diff-add-fg/10 text-diff-add-fg";
    case "caution":
      return "bg-warning/10 text-warning";
    case "blocked":
      return "bg-destructive/10 text-destructive";
  }
}

/** Verdict → the wash and edge of the Summary's verdict block: the chip's own hue, faint, so the
 * block reads as the chip's claim spread under its counts rather than a fourth colour. Here
 * beside `verdictTone` so the two cannot drift apart. A `switch` with no `default`, for the same
 * reason. */
export function verdictWash(verdict: ReviewVerdict): string {
  switch (verdict) {
    case "ready":
      return "border-diff-add-fg/25 bg-diff-add-fg/5";
    case "caution":
      return "border-warning/30 bg-warning/5";
    case "blocked":
      return "border-destructive/30 bg-destructive/5";
  }
}

export function VerdictChip({
  verdict,
  className,
}: {
  verdict: ReviewVerdict;
  className?: string;
}): ReactElement {
  return (
    <span className={cn(PILL, "font-medium", verdictTone(verdict), className)}>{verdict}</span>
  );
}

/** The verdict as a coloured word, for the start tab's review rows: no wash, so a column of them
 * stays quiet. */
export function VerdictWord({ verdict }: { verdict: ReviewVerdict }): ReactElement {
  return (
    <span className={cn("shrink-0 text-[11.5px] font-medium", verdictInk(verdict))}>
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
