import type { ReactElement } from "react";
import { Minus, Plus } from "lucide-react";
import type { ZoomPane } from "@/components/DiagramZoomPane";
import { GLASS_DIVIDER } from "@/components/Glass";
import { Button } from "@/components/ui/button";
import { ShortcutHint } from "@/components/ui/kbd";
import { TooltipHint } from "@/components/ui/tooltip";
import { ZOOM_STEP, zoomLabel } from "@/lib/diagram-view";

type ZoomControlsProps = {
  zoom: ZoomPane;
  surface: "inline" | "full";
  buttonClass: string;
};

export function ZoomControls({ zoom, surface, buttonClass }: ZoomControlsProps): ReactElement {
  const inline = surface === "inline";
  const iconSize = inline ? "icon-xs" : "icon-sm";
  return (
    <>
      <TooltipHint content={<ShortcutHint id="diagram.zoomOut" />}>
        <Button
          variant="ghost"
          size={iconSize}
          className={buttonClass}
          aria-label="Zoom out"
          onClick={() => zoom.zoomBy(1 / ZOOM_STEP)}
        >
          <Minus />
        </Button>
      </TooltipHint>
      <span
        className={
          inline
            ? "w-9 text-center text-2xs text-text-muted tabular-nums"
            : "w-12 text-center text-xs text-text-muted tabular-nums"
        }
      >
        {zoom.view === null ? "" : zoomLabel(zoom.view.scale)}
      </span>
      <TooltipHint content={<ShortcutHint id="diagram.zoomIn" />}>
        <Button
          variant="ghost"
          size={iconSize}
          className={buttonClass}
          aria-label="Zoom in"
          onClick={() => zoom.zoomBy(ZOOM_STEP)}
        >
          <Plus />
        </Button>
      </TooltipHint>
      {!inline && <span aria-hidden="true" className={GLASS_DIVIDER} />}
      <TooltipHint content={<ShortcutHint id="diagram.fit" />}>
        <Button
          variant="ghost"
          size={inline ? "xs" : "sm"}
          className={buttonClass}
          onClick={() => zoom.fit()}
        >
          Fit
        </Button>
      </TooltipHint>
    </>
  );
}
