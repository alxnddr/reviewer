import type { ReactElement } from "react";
import { MessageSquare } from "lucide-react";
import { countLabel } from "../../../shared/plural";
import { Button } from "@/components/ui/button";
import { ShortcutHint } from "@/components/ui/kbd";
import { TooltipHint } from "@/components/ui/tooltip";
import { selectActiveComments, useReviewStore } from "@/stores/review";
import { useUiPrefsStore } from "@/stores/ui-prefs";

export function CommentsToggle({ disabled }: { disabled: boolean }): ReactElement {
  const collapsed = useUiPrefsStore((state) => state.commentsCollapsed);
  const toggle = useUiPrefsStore((state) => state.toggleComments);
  const count = useReviewStore((state) => selectActiveComments(state).length);
  const shown = !disabled && count > 0;

  return (
    <TooltipHint
      side="bottom"
      align="end"
      content={
        <ShortcutHint id="comments.toggle" label={collapsed ? "Show comments" : "Hide comments"} />
      }
    >
      <Button
        variant="chrome"
        size="icon"
        className="app-region-no-drag w-auto min-w-[26px] gap-1 px-1.5"
        aria-label={shown ? `Comments, ${countLabel(count, "comment")}` : "Comments"}
        disabled={disabled}
        aria-pressed={!disabled && !collapsed}
        onClick={toggle}
      >
        <MessageSquare />
        {shown && <span className="text-xs tabular-nums">{count}</span>}
      </Button>
    </TooltipHint>
  );
}
