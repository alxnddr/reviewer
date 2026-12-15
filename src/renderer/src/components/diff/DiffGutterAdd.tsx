import { memo, useCallback, useState, type ReactElement, type RefObject } from "react";
import type { CodeViewHandle, CodeViewProps } from "@pierre/diffs/react";
import type { CodeViewItem } from "@pierre/diffs";
import { Plus } from "lucide-react";
import type { ReviewAnchor } from "../../../../shared/review";
import {
  pickAddAnchor,
  selectionRange,
  type DiffSlot,
  type HoveredLine,
} from "../../../../shared/diff/comment-annotations";
import { Button } from "@/components/ui/button";
import { TooltipHint } from "@/components/ui/tooltip";

type GutterUtilityRenderer = NonNullable<CodeViewProps<DiffSlot>["renderGutterUtility"]>;

export function useGutterUtility(
  handleRef: RefObject<CodeViewHandle<DiffSlot> | null>,
  onOpenDraft: (fileId: string, anchor: ReviewAnchor) => void,
): GutterUtilityRenderer {
  return useCallback<GutterUtilityRenderer>(
    (getHoveredLine, item) => (
      <GutterAddButton
        getHoveredLine={getHoveredLine}
        item={item}
        handleRef={handleRef}
        onOpenDraft={onOpenDraft}
      />
    ),
    [handleRef, onOpenDraft],
  );
}

type GutterAddButtonProps = {
  getHoveredLine: Parameters<GutterUtilityRenderer>[0];
  item: CodeViewItem<DiffSlot>;
  handleRef: RefObject<CodeViewHandle<DiffSlot> | null>;
  onOpenDraft: (fileId: string, anchor: ReviewAnchor) => void;
};

const GutterAddButton = memo(function GutterAddButton({
  getHoveredLine,
  item,
  handleRef,
  onOpenDraft,
}: GutterAddButtonProps): ReactElement {
  const [ranged, setRanged] = useState(false);
  // Read on each way in: Pierre fires per line of a drag and moves this slot between rows.
  const syncRanged = useCallback((): void => {
    setRanged(selectionRange(handleRef.current?.getSelectedLines() ?? null, item.id) !== null);
  }, [handleRef, item.id]);

  return (
    <TooltipHint
      side="right"
      align="center"
      content={ranged ? "Comment on the selected lines" : "Comment on this line"}
    >
      <Button
        type="button"
        size="icon-xs"
        className="hover:bg-primary"
        aria-label={ranged ? "Add a comment on the selected lines" : "Add a comment on this line"}
        onPointerEnter={syncRanged}
        onPointerMove={syncRanged}
        onPointerDown={syncRanged}
        onFocus={syncRanged}
        // Restores what Pierre's [data-utility-button] carried, or the button paints under the line numbers.
        style={{ position: "relative", zIndex: 4, marginRight: "calc(-1lh + 1ch)" }}
        onClick={() => {
          const handle = handleRef.current;
          const raw = getHoveredLine();
          let hovered: HoveredLine | null = null;
          if (raw !== undefined && "side" in raw) {
            const side = raw.side;
            if (side === "additions" || side === "deletions") {
              hovered = { lineNumber: raw.lineNumber, side };
            }
          }
          const anchor = pickAddAnchor(
            item.id,
            hovered,
            handle?.getSelectedLines() ?? null,
            item.type === "diff" ? item.fileDiff.hunks : [],
          );
          if (anchor !== null) {
            onOpenDraft(item.id, anchor);
            handle?.clearSelectedLines();
            setRanged(false);
          }
        }}
      >
        <Plus />
      </Button>
    </TooltipHint>
  );
});
