import { type ReactElement } from "react";
import { ChevronLeft, ChevronRight, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { GLASS_DIVIDER, GLASS_MUTED } from "@/components/Glass";
import { ShortcutHint } from "@/components/ui/kbd";
import { TooltipHint } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

type CommentNavIndicatorProps = {
  position: number;
  count: number;
  onPrevious: () => void;
  onNext: () => void;
  onRecenter: () => void;
  onClose: () => void;
};

export function CommentNavIndicator({
  position,
  count,
  onPrevious,
  onNext,
  onRecenter,
  onClose,
}: CommentNavIndicatorProps): ReactElement {
  return (
    <div
      role="group"
      aria-label="Review comments"
      data-glass
      className="pointer-events-auto flex items-center gap-0.5 rounded-full p-1 text-popover-foreground"
    >
      <TooltipHint content={<ShortcutHint id="comment.previous" />} side="top" align="center">
        <Button
          variant="ghost"
          size="icon-sm"
          className={cn("rounded-full", GLASS_MUTED)}
          aria-label="Previous comment"
          onClick={onPrevious}
        >
          <ChevronLeft />
        </Button>
      </TooltipHint>

      <TooltipHint content="Scroll back to this comment" side="top" align="center">
        <Button
          variant="ghost"
          size="sm"
          className={cn("rounded-full px-2 tabular-nums", GLASS_MUTED)}
          aria-label={`Comment ${position} of ${count} — scroll back to it`}
          onClick={onRecenter}
        >
          <span className="text-foreground">{position}</span>
          <span aria-hidden="true" className="text-text-faint">
            /
          </span>
          <span className="text-text-muted">{count}</span>
        </Button>
      </TooltipHint>

      <TooltipHint content={<ShortcutHint id="comment.next" />} side="top" align="center">
        <Button
          variant="ghost"
          size="icon-sm"
          className={cn("rounded-full", GLASS_MUTED)}
          aria-label="Next comment"
          onClick={onNext}
        >
          <ChevronRight />
        </Button>
      </TooltipHint>

      <span aria-hidden="true" className={GLASS_DIVIDER} />

      <TooltipHint content={<ShortcutHint id="comment.stop" />} side="top" align="center">
        <Button
          variant="ghost"
          size="icon-sm"
          className={cn("rounded-full", GLASS_MUTED)}
          aria-label="Stop navigating comments"
          // Wrapped: a click event passed straight through would land in the session-bound id slot.
          onClick={() => onClose()}
        >
          <X />
        </Button>
      </TooltipHint>
    </div>
  );
}
