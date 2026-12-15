import type { ReactElement } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ShortcutHint } from "@/components/ui/kbd";
import { TooltipHint } from "@/components/ui/tooltip";
import { selectCanTravel, useReviewStore } from "@/stores/review";

export function HistoryButtons(): ReactElement {
  const canGoBack = useReviewStore((state) => selectCanTravel(state, "back"));
  const canGoForward = useReviewStore((state) => selectCanTravel(state, "forward"));
  const goBack = useReviewStore((state) => state.goBack);
  const goForward = useReviewStore((state) => state.goForward);

  return (
    <div className="app-region-no-drag flex items-center">
      <TooltipHint side="bottom" align="start" content={<ShortcutHint id="history.back" />}>
        <Button
          variant="chrome"
          size="icon"
          aria-label="Back"
          disabled={!canGoBack}
          // An arrow, not onClick={goBack}: the action's first parameter is not the click event.
          onClick={() => goBack()}
        >
          <ChevronLeft />
        </Button>
      </TooltipHint>
      <TooltipHint side="bottom" align="start" content={<ShortcutHint id="history.forward" />}>
        <Button
          variant="chrome"
          size="icon"
          aria-label="Forward"
          disabled={!canGoForward}
          onClick={() => goForward()}
        >
          <ChevronRight />
        </Button>
      </TooltipHint>
    </div>
  );
}
