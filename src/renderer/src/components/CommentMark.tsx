import { type ReactElement } from "react";
import { CircleSlash, Undo2 } from "lucide-react";
import type { CommentDiscard } from "../../../shared/comment-discard";
import { Button } from "@/components/ui/button";
import { TooltipHint } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

// The reader's discard of a finding, drawn once for the card, the rail and the Summary. It is
// greyscale where `CommentMeta`'s severity is coloured: hue is what the review said, ink is what
// the reader did, and it keeps the discard apart from the warning-toned Outdated row.

function DiscardGlyph({ className }: { className?: string }): ReactElement {
  return <CircleSlash aria-hidden="true" className={cn("size-3 shrink-0", className)} />;
}

/** The discard as the card and the Summary show it: a quiet "Discarded" line, with the reader's
 * note under it. Null for a kept finding, so it reserves nothing. */
export function CommentMark({
  discard,
  className,
}: {
  discard: CommentDiscard | null;
  className?: string;
}): ReactElement | null {
  if (discard === null) {
    return null;
  }
  return (
    <div className={cn("flex flex-col gap-0.5 text-xs text-text-muted", className)}>
      <span className="flex items-center gap-1.5">
        <DiscardGlyph />
        Discarded
      </span>
      {discard.note !== null && (
        <p className="pl-[18px] whitespace-pre-wrap text-muted-foreground select-text">
          {discard.note}
        </p>
      )}
    </div>
  );
}

/** The discard where there is room for a glyph and nothing else: the rail row and the Post to
 * GitHub sheet. The words travel in the row's hover hint (`commentMarkLabel`). */
export function CommentMarkGlyph(): ReactElement {
  // `--text-muted`, not the fainter step: the row it sits in is already dimmed, and a faint glyph
  // inside a dimmed row was invisible on screen.
  return (
    <span className="shrink-0 text-text-muted">
      <DiscardGlyph />
    </span>
  );
}

/** The discard as a sentence for the rail's hover hint, or null for a kept finding. */
export function commentMarkLabel(
  discard: CommentDiscard | null,
  onPullRequest: boolean,
): string | null {
  if (discard === null) {
    return null;
  }
  const held = onPullRequest ? " It is not posted." : "";
  const note = discard.note === null ? "" : ` Your note: ${discard.note}`;
  return `You discarded this.${held}${note}`;
}

/** The card toolbar's one glyph for triage: Discard a kept finding, Restore a discarded one. */
export function DiscardToggle({
  discarded,
  onToggle,
}: {
  discarded: boolean;
  onToggle: () => void;
}): ReactElement {
  const label = discarded ? "Restore" : "Discard";
  return (
    <TooltipHint content={label} side="top" align="center">
      <Button
        variant="ghost"
        size="icon-xs"
        aria-label={label}
        aria-pressed={discarded}
        onClick={onToggle}
        className="text-text-muted hover:bg-foreground/10 hover:text-foreground dark:hover:bg-foreground/10"
      >
        {discarded ? <Undo2 className="size-3.5" /> : <DiscardGlyph className="size-3.5" />}
      </Button>
    </TooltipHint>
  );
}
