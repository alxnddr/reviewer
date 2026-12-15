import { useState, type ReactElement } from "react";
import { ReviewRail } from "@/components/ReviewRail";
import { SelectionPanel, SelectionRow } from "@/components/SelectionPanel";
import { selectActiveSlice, useReviewStore } from "@/stores/review";

export function SidebarNav(): ReactElement {
  const diff = useReviewStore((state) => selectActiveSlice(state)?.diff ?? null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [commentsExpanded, setCommentsExpanded] = useState(false);
  const [layersExpanded, setLayersExpanded] = useState(true);

  const treeReady = diff !== null && diff.phase === "loaded";
  const showTree = treeReady && !pickerOpen;

  return (
    <div
      className="flex min-h-0 flex-1 flex-col"
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !pickerOpen || !treeReady) {
          return;
        }
        // Not from a field: a combobox handles its own Escape.
        const target = event.target;
        if (
          target instanceof HTMLElement &&
          (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)
        ) {
          return;
        }
        event.preventDefault();
        setPickerOpen(false);
      }}
    >
      <SelectionRow
        expanded={!showTree}
        onToggle={() => setPickerOpen((open) => !open)}
        locked={!treeReady}
      />
      {showTree && diff.phase === "loaded" ? (
        <ReviewRail
          diff={diff}
          layersExpanded={layersExpanded}
          onToggleLayers={() => setLayersExpanded((value) => !value)}
          commentsExpanded={commentsExpanded}
          onToggleComments={() => setCommentsExpanded((value) => !value)}
        />
      ) : (
        <SelectionPanel />
      )}
    </div>
  );
}
