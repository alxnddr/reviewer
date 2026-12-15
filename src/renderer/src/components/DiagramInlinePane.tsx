import type { KeyboardEvent as ReactKeyboardEvent, ReactElement, ReactNode } from "react";
import { Maximize2 } from "lucide-react";
import { ZoomControls } from "@/components/DiagramZoomControls";
import { applyZoomKey, placed, useZoomPane } from "@/components/DiagramZoomPane";
import { Button } from "@/components/ui/button";
import { ShortcutHint } from "@/components/ui/kbd";
import { POPOVER_SURFACE } from "@/components/ui/surface";
import { TooltipHint } from "@/components/ui/tooltip";
import {
  doubleClickOpens,
  INLINE_FRAME,
  INLINE_MAX_HEIGHT,
  inlineBox,
  type Size,
} from "@/lib/diagram-view";
import { shortcutBlocked } from "@/lib/shortcut-guard";
import { cn } from "@/lib/utils";

type InlinePaneProps = {
  natural: Size;
  onOpen: () => void;
  children: ReactNode;
};

export function InlinePane({ natural, onOpen, children }: InlinePaneProps): ReactElement {
  const zoom = useZoomPane(natural, INLINE_FRAME, "inline");
  const { view, zoomed } = zoom;

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    if (shortcutBlocked(event.nativeEvent)) {
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      onOpen();
    } else if (applyZoomKey(event.key, zoom, zoomed)) {
      event.preventDefault();
    }
  };

  return (
    <div className="group/diagram relative block" style={inlineBox(natural, INLINE_MAX_HEIGHT)}>
      <div
        ref={zoom.paneRef}
        tabIndex={0}
        role="img"
        aria-label="Diagram — pinch or press + and − to zoom, drag to pan once zoomed, double-click or press Enter to open it full window"
        className={cn(
          "absolute inset-0 overflow-hidden rounded-md outline-none select-none focus-visible:ring-3 focus-visible:ring-ring/50",
          zoomed && "touch-none",
          zoomed && (zoom.dragging ? "cursor-grabbing" : "cursor-grab"),
          !zoomed && "cursor-default",
        )}
        onKeyDown={onKeyDown}
        onDoubleClick={() => {
          if (doubleClickOpens(zoom.travels.current)) {
            onOpen();
          }
        }}
        {...zoom.pointer}
      >
        <div
          className="absolute top-0 left-0 size-full"
          style={zoom.fitted || view === null ? undefined : placed(natural, view)}
        >
          {children}
        </div>
      </div>
      <div
        className={cn(
          POPOVER_SURFACE,
          "pointer-events-none absolute top-1.5 right-1.5 flex items-center gap-0.5 p-0.5 opacity-0 transition-opacity duration-(--duration-fast)",
          "group-hover/diagram:pointer-events-auto group-hover/diagram:opacity-100",
          "group-has-[:focus-visible]/diagram:pointer-events-auto group-has-[:focus-visible]/diagram:opacity-100",
        )}
      >
        <ZoomControls zoom={zoom} surface="inline" buttonClass="text-text-muted" />
        <TooltipHint content={<ShortcutHint id="diagram.open" />}>
          <Button
            variant="ghost"
            size="icon-xs"
            className="text-text-muted"
            aria-label="Open the diagram full window"
            onClick={() => onOpen()}
          >
            <Maximize2 />
          </Button>
        </TooltipHint>
      </div>
    </div>
  );
}
