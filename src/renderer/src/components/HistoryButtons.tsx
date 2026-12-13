import type { ReactElement } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ShortcutHint } from "@/components/ui/kbd";
import { TooltipHint } from "@/components/ui/tooltip";
import { selectCanTravel, useReviewStore } from "@/stores/review";

/** Back and forward through the tab on screen's history (`lib/history.ts`), a browser's ‹ ›.
 *
 * First in the title bar after the traffic lights, ahead of the sidebar toggle and the tab
 * strip: they act on whichever tab is active, the way a browser's do, and putting them left of
 * everything that comes and goes (the toggle is absent on a start screen) is what keeps them in
 * one place under the pointer. For the same reason they are disabled, never hidden, when there is
 * nowhere to go — on a start tab, which has no history, and at either end of a review tab's — so
 * nothing in the bar moves when the reader takes their first step.
 *
 * They replaced a "← Back to overview" pill that floated over the diff for as long as the reader
 * was on a *trip* away from the overview. That pill covered code, could only ever go to one
 * place, and came and went on a rule the reader had to learn; these go back from anywhere to
 * anywhere, and are always where they were.
 *
 * Tooltips name the menu chords off the registry, so they and the `?` sheet cannot disagree; a
 * disabled button takes no pointer (`ui/button.tsx`), so a disabled one shows none, which is
 * right — there is nothing it would do. */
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
          // Invoked, not handed over: the action's first parameter is a session id, and React
          // would hand it the click event.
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
