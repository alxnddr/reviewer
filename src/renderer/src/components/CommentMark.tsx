import { type ReactElement } from "react";
import { CircleSlash, Undo2 } from "lucide-react";
import type { CommentDiscard } from "../../../shared/comment-discard";
import { Button } from "@/components/ui/button";
import { TooltipHint } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

function DiscardGlyph({ className }: { className?: string }): ReactElement {
  return <CircleSlash aria-hidden="true" className={cn("size-3 shrink-0", className)} />;
}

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

export function CommentMarkGlyph(): ReactElement {
  return (
    <span className="shrink-0 text-text-muted">
      <DiscardGlyph />
    </span>
  );
}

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
