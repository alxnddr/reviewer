import type { ReactElement } from "react";
import { Columns2, Rows3 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { TooltipHint } from "@/components/ui/tooltip";
import {
  activeTabStop,
  selectActiveSlice,
  useReviewStore,
  type ReviewState,
  type SessionsView,
} from "@/stores/review";
import { useUiPrefsStore } from "@/stores/ui-prefs";

type DiffPresence = "absent" | "loading" | "present";

export type DiffPresenceView = SessionsView & Pick<ReviewState, "activeStartTabId">;

export function selectDiffPresence(state: DiffPresenceView): DiffPresence {
  if (activeTabStop(state)?.kind !== "session") {
    return "absent";
  }
  const phase = selectActiveSlice(state)?.diff?.phase ?? null;
  if (phase === "loading") {
    return "loading";
  }
  return phase === "loaded" ? "present" : "absent";
}

export function DiffStyleToggle(): ReactElement {
  const presence = useReviewStore(selectDiffPresence);
  const diffStyle = useUiPrefsStore((state) => state.diffStyle);
  const setDiffStyle = useUiPrefsStore((state) => state.setDiffStyle);

  const split = diffStyle === "split";
  const Icon = split ? Columns2 : Rows3;

  return (
    <TooltipHint
      side="bottom"
      align="end"
      content={split ? "Switch to unified view" : "Switch to split view"}
    >
      <Button
        variant="chrome"
        size="icon"
        className="app-region-no-drag"
        disabled={presence !== "present"}
        aria-label={`Switch to ${split ? "unified" : "split"} view`}
        onClick={() => setDiffStyle(split ? "unified" : "split")}
      >
        <Icon />
      </Button>
    </TooltipHint>
  );
}
