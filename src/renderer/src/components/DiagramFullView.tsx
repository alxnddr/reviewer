import {
  useEffect,
  useSyncExternalStore,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactElement,
  type ReactNode,
} from "react";
import { ArrowLeft, Maximize, Minimize } from "lucide-react";
import { ZoomControls } from "@/components/DiagramZoomControls";
import { applyZoomKey, placed, useZoomPane } from "@/components/DiagramZoomPane";
import { GLASS_DIVIDER, GLASS_MUTED, GLASS_PRIMARY } from "@/components/Glass";
import { Button } from "@/components/ui/button";
import { ShortcutHint } from "@/components/ui/kbd";
import { TooltipHint } from "@/components/ui/tooltip";
import { VIEWER_FRAME, type Size } from "@/lib/diagram-view";
import { chordOrTyping } from "@/lib/shortcut-guard";
import { cn } from "@/lib/utils";

const GLASS_BUTTON = cn("rounded-full", GLASS_MUTED);

export function leaveNativeFullscreen(): void {
  if (document.fullscreenElement !== null) {
    document.exitFullscreen().catch(() => {});
  }
}

function toggleNativeFullscreen(): void {
  if (document.fullscreenElement === null) {
    // On documentElement so portals (tooltips, sheets) stay above the fullscreen top layer.
    document.documentElement.requestFullscreen().catch(() => {});
  } else {
    leaveNativeFullscreen();
  }
}

function subscribeFullscreen(listener: () => void): () => void {
  document.addEventListener("fullscreenchange", listener);
  return () => document.removeEventListener("fullscreenchange", listener);
}

const readFullscreen = (): boolean => document.fullscreenElement !== null;

function FullscreenButton(): ReactElement {
  const nativeFullscreen = useSyncExternalStore(subscribeFullscreen, readFullscreen);
  return (
    <>
      <span aria-hidden="true" className={GLASS_DIVIDER} />
      <TooltipHint
        content={
          <ShortcutHint
            id="diagram.fullscreen"
            label={nativeFullscreen ? "Leave full screen" : "Full screen"}
          />
        }
      >
        <Button
          variant="ghost"
          size="icon-sm"
          className={GLASS_BUTTON}
          aria-label={nativeFullscreen ? "Leave full screen" : "Enter full screen"}
          onClick={() => toggleNativeFullscreen()}
        >
          {nativeFullscreen ? <Minimize /> : <Maximize />}
        </Button>
      </TooltipHint>
    </>
  );
}

type FullViewProps = {
  natural: Size;
  onBack: () => void;
  children: ReactNode;
};

export function FullView({ natural, onBack, children }: FullViewProps): ReactElement {
  const zoom = useZoomPane(natural, VIEWER_FRAME, "full");
  const { view } = zoom;
  const fullscreenEnabled = document.fullscreenEnabled;

  useEffect(() => () => leaveNativeFullscreen(), []);

  // chordOrTyping, not shortcutBlocked: the modal check would block the dialog's own keys.
  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    if (chordOrTyping(event.nativeEvent)) {
      return;
    }
    if (event.key === "f") {
      if (fullscreenEnabled) {
        event.preventDefault();
        toggleNativeFullscreen();
      }
    } else if (applyZoomKey(event.key, zoom, true)) {
      event.preventDefault();
    }
  };

  return (
    <div className="relative flex min-h-0 flex-1 flex-col" onKeyDown={onKeyDown}>
      <div
        ref={zoom.paneRef}
        tabIndex={0}
        role="img"
        aria-label="Diagram — scroll, drag or use the arrow keys to pan, pinch or + and − to zoom, Esc to go back"
        className={cn(
          "relative min-h-0 flex-1 touch-none overflow-hidden outline-none select-none focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:ring-inset",
          zoom.dragging ? "cursor-grabbing" : "cursor-grab",
        )}
        {...zoom.pointer}
      >
        {view !== null && (
          <div className="absolute top-0 left-0" style={placed(natural, view)}>
            {children}
          </div>
        )}
      </div>
      <div
        role="toolbar"
        aria-label="Diagram"
        data-glass
        className="absolute bottom-3 left-1/2 flex -translate-x-1/2 items-center gap-0.5 rounded-full p-1 text-popover-foreground"
      >
        <TooltipHint content={<ShortcutHint id="diagram.close" label="Back to where you were" />}>
          <Button
            variant="ghost"
            className={cn("rounded-full", GLASS_PRIMARY)}
            onClick={() => onBack()}
          >
            <ArrowLeft aria-hidden="true" data-icon="inline-start" />
            Back
          </Button>
        </TooltipHint>
        <span aria-hidden="true" className={GLASS_DIVIDER} />
        <ZoomControls zoom={zoom} surface="full" buttonClass={GLASS_BUTTON} />
        <TooltipHint content={<ShortcutHint id="diagram.actualSize" />}>
          <Button
            variant="ghost"
            size="sm"
            className={GLASS_BUTTON}
            onClick={() => zoom.actualSize()}
          >
            100%
          </Button>
        </TooltipHint>
        {fullscreenEnabled && <FullscreenButton />}
      </div>
    </div>
  );
}
