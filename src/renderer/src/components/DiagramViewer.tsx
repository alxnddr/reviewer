import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactElement,
  type ReactNode,
  type RefObject,
} from "react";
import { ArrowLeft, Maximize, Maximize2, Minimize, Minus, Plus } from "lucide-react";
import { GLASS_DIVIDER, GLASS_MUTED, GLASS_PRIMARY } from "@/components/Glass";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { ShortcutHint } from "@/components/ui/kbd";
import { POPOVER_SURFACE } from "@/components/ui/surface";
import { TooltipHint } from "@/components/ui/tooltip";
import {
  actualSizeView,
  CLICK_SLOP,
  doubleClickOpens,
  escapeIntent,
  fitView,
  holdView,
  INLINE_FRAME,
  INLINE_MAX_HEIGHT,
  inlineBox,
  PAN_STEP,
  panBy,
  paneCenter,
  pastFit,
  pressTravel,
  settleView,
  VIEWER_FRAME,
  wheelIntent,
  wheelPanDelta,
  wheelZoomFactor,
  ZOOM_STEP,
  zoomAt,
  zoomLabel,
  type Frame,
  type Size,
  type View,
} from "@/lib/diagram-view";
import { chordOrTyping, shortcutBlocked } from "@/lib/shortcut-guard";
import { cn } from "@/lib/utils";

type DiagramFrameProps = {
  natural: Size;
  children: ReactNode;
};

export function DiagramFrame({ natural, children }: DiagramFrameProps): ReactElement {
  const [open, setOpen] = useState(false);
  return (
    <Dialog
      open={open}
      onOpenChange={(next, details) => {
        if (
          !next &&
          details.reason === "escape-key" &&
          escapeIntent(document.fullscreenElement !== null) === "leaveFullscreen"
        ) {
          details.cancel();
          leaveNativeFullscreen();
          return;
        }
        setOpen(next);
      }}
    >
      <InlinePane natural={natural} onOpen={() => setOpen(true)}>
        {children}
      </InlinePane>
      <DialogContent variant="full" showCloseButton={false}>
        <DialogTitle className="sr-only">Diagram</DialogTitle>
        <FullView natural={natural} onBack={() => setOpen(false)}>
          {children}
        </FullView>
      </DialogContent>
    </Dialog>
  );
}

function leaveNativeFullscreen(): void {
  if (document.fullscreenElement !== null) {
    document.exitFullscreen().catch(() => {});
  }
}

function subscribeFullscreen(listener: () => void): () => void {
  document.addEventListener("fullscreenchange", listener);
  return () => document.removeEventListener("fullscreenchange", listener);
}

const readFullscreen = (): boolean => document.fullscreenElement !== null;

function usePaneSize(paneRef: RefObject<HTMLDivElement | null>): Size | null {
  const [size, setSize] = useState<Size | null>(null);
  useLayoutEffect(() => {
    const pane = paneRef.current;
    if (pane === null) {
      return;
    }
    const update = (width: number, height: number): void => {
      setSize((previous) =>
        previous?.width === width && previous.height === height ? previous : { width, height },
      );
    };
    update(pane.clientWidth, pane.clientHeight);
    const observer = new ResizeObserver(([entry]) => {
      if (entry !== undefined) {
        update(entry.contentRect.width, entry.contentRect.height);
      }
    });
    observer.observe(pane);
    return () => observer.disconnect();
  }, [paneRef]);
  return size;
}

type Point = { x: number; y: number };

type Press = { pointer: number; at: Point; start: Point; far: number; drags: boolean };

function resolveView(current: View | "fit", natural: Size, pane: Size, frame: Frame): View {
  return current === "fit"
    ? fitView(natural, pane, frame)
    : holdView(current, natural, pane, frame);
}

type ZoomPane = {
  paneRef: RefObject<HTMLDivElement | null>;
  view: View | null;
  zoomed: boolean;
  fitted: boolean;
  dragging: boolean;
  zoomBy: (factor: number) => void;
  pan: (dx: number, dy: number) => void;
  fit: () => void;
  actualSize: () => void;
  travels: RefObject<number[]>;
  pointer: {
    onPointerDown: (event: ReactPointerEvent<HTMLDivElement>) => void;
    onPointerMove: (event: ReactPointerEvent<HTMLDivElement>) => void;
    onPointerUp: (event: ReactPointerEvent<HTMLDivElement>) => void;
    onPointerCancel: (event: ReactPointerEvent<HTMLDivElement>) => void;
  };
};

function useZoomPane(natural: Size, frame: Frame, surface: "inline" | "full"): ZoomPane {
  const paneRef = useRef<HTMLDivElement>(null);
  const viewport = usePaneSize(paneRef);
  const [chosen, setChosen] = useState<View | "fit">("fit");
  const [dragging, setDragging] = useState(false);
  const press = useRef<Press | null>(null);
  const travels = useRef<number[]>([]);

  useEffect(() => {
    const pane = paneRef.current;
    if (pane === null || viewport === null) {
      return;
    }
    const onWheel = (event: WheelEvent): void => {
      const intent = wheelIntent(event, surface);
      if (intent === "pass") {
        return;
      }
      event.preventDefault();
      const settle = (next: View): View | "fit" => settleView(next, natural, viewport, frame);
      if (intent === "pan") {
        const { dx, dy } = wheelPanDelta(event.deltaX, event.deltaY, event.deltaMode);
        setChosen((current) =>
          settle(
            panBy(resolveView(current, natural, viewport, frame), dx, dy, natural, viewport, frame),
          ),
        );
        return;
      }
      const rect = pane.getBoundingClientRect();
      const point = { x: event.clientX - rect.left, y: event.clientY - rect.top };
      const factor = wheelZoomFactor(event.deltaY, event.deltaMode, event.ctrlKey);
      setChosen((current) => {
        const view = resolveView(current, natural, viewport, frame);
        return settle(zoomAt(view, view.scale * factor, point, natural, viewport, frame));
      });
    };
    pane.addEventListener("wheel", onWheel, { passive: false });
    return () => pane.removeEventListener("wheel", onWheel);
  }, [natural, viewport, frame, surface]);

  const view = viewport === null ? null : resolveView(chosen, natural, viewport, frame);
  const zoomed = view !== null && viewport !== null && pastFit(view, natural, viewport, frame);

  const step = (next: (current: View, pane: Size) => View): void => {
    if (viewport !== null) {
      setChosen((current) =>
        settleView(
          next(resolveView(current, natural, viewport, frame), viewport),
          natural,
          viewport,
          frame,
        ),
      );
    }
  };
  const zoomBy = (factor: number): void => {
    step((current, pane) =>
      zoomAt(current, current.scale * factor, paneCenter(pane), natural, pane, frame),
    );
  };
  const pan = (dx: number, dy: number): void => {
    step((current, pane) => panBy(current, dx, dy, natural, pane, frame));
  };
  const actualSize = (): void => {
    step((current, pane) => actualSizeView(current, natural, pane, frame));
  };

  const endPress = (travel: number): void => {
    press.current = null;
    setDragging(false);
    travels.current = [...travels.current, travel].slice(-2);
  };

  const pointer: ZoomPane["pointer"] = {
    onPointerDown: (event) => {
      if (event.button !== 0) {
        return;
      }
      const start = { x: event.clientX, y: event.clientY };
      const drags = surface === "full" || zoomed;
      press.current = { pointer: event.pointerId, at: start, start, far: 0, drags };
      if (drags) {
        event.currentTarget.setPointerCapture(event.pointerId);
        setDragging(true);
      }
    },
    onPointerMove: (event) => {
      const from = press.current;
      if (from?.pointer !== event.pointerId) {
        return;
      }
      const now = { x: event.clientX, y: event.clientY };
      press.current = { ...from, at: now, far: pressTravel(from.far, from.start, now) };
      if (from.drags) {
        pan(now.x - from.at.x, now.y - from.at.y);
      }
    },
    onPointerUp: (event) => {
      const from = press.current;
      if (from?.pointer === event.pointerId) {
        endPress(from.far);
      }
    },
    onPointerCancel: () => endPress(CLICK_SLOP + 1),
  };

  return {
    paneRef,
    view,
    zoomed,
    fitted: chosen === "fit",
    dragging,
    zoomBy,
    pan,
    fit: () => setChosen("fit"),
    actualSize,
    travels,
    pointer,
  };
}

function placed(natural: Size, view: View): { width: number; height: number; transform: string } {
  return {
    width: natural.width * view.scale,
    height: natural.height * view.scale,
    transform: `translate(${view.x}px, ${view.y}px)`,
  };
}

function InlinePane({
  natural,
  onOpen,
  children,
}: DiagramFrameProps & { onOpen: () => void }): ReactElement {
  const zoom = useZoomPane(natural, INLINE_FRAME, "inline");
  const { view, zoomed } = zoom;

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    if (shortcutBlocked(event.nativeEvent)) {
      return;
    }
    switch (event.key) {
      case "Enter":
        event.preventDefault();
        onOpen();
        break;
      case "+":
      case "=":
        event.preventDefault();
        zoom.zoomBy(ZOOM_STEP);
        break;
      case "-":
      case "_":
        event.preventDefault();
        zoom.zoomBy(1 / ZOOM_STEP);
        break;
      case "0":
        event.preventDefault();
        zoom.fit();
        break;
      case "1":
        event.preventDefault();
        zoom.actualSize();
        break;
      case "ArrowLeft":
      case "ArrowRight":
      case "ArrowUp":
      case "ArrowDown":
        if (zoomed) {
          event.preventDefault();
          panForArrow(event.key, zoom.pan);
        }
        break;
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
          zoomed ? (zoom.dragging ? "cursor-grabbing" : "cursor-grab") : "cursor-default",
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
        <TooltipHint content={<ShortcutHint id="diagram.zoomOut" />}>
          <Button
            variant="ghost"
            size="icon-xs"
            className="text-text-muted"
            aria-label="Zoom out"
            onClick={() => zoom.zoomBy(1 / ZOOM_STEP)}
          >
            <Minus />
          </Button>
        </TooltipHint>
        <span className="w-9 text-center text-2xs text-text-muted tabular-nums">
          {view === null ? "" : zoomLabel(view.scale)}
        </span>
        <TooltipHint content={<ShortcutHint id="diagram.zoomIn" />}>
          <Button
            variant="ghost"
            size="icon-xs"
            className="text-text-muted"
            aria-label="Zoom in"
            onClick={() => zoom.zoomBy(ZOOM_STEP)}
          >
            <Plus />
          </Button>
        </TooltipHint>
        <TooltipHint content={<ShortcutHint id="diagram.fit" />}>
          <Button variant="ghost" size="xs" className="text-text-muted" onClick={() => zoom.fit()}>
            Fit
          </Button>
        </TooltipHint>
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

function panForArrow(
  key: "ArrowLeft" | "ArrowRight" | "ArrowUp" | "ArrowDown",
  pan: (dx: number, dy: number) => void,
): void {
  switch (key) {
    case "ArrowLeft":
      pan(PAN_STEP, 0);
      break;
    case "ArrowRight":
      pan(-PAN_STEP, 0);
      break;
    case "ArrowUp":
      pan(0, PAN_STEP);
      break;
    case "ArrowDown":
      pan(0, -PAN_STEP);
      break;
  }
}

function FullView({
  natural,
  onBack,
  children,
}: DiagramFrameProps & { onBack: () => void }): ReactElement {
  const zoom = useZoomPane(natural, VIEWER_FRAME, "full");
  const { view } = zoom;
  const nativeFullscreen = useSyncExternalStore(subscribeFullscreen, readFullscreen);
  const fullscreenEnabled = document.fullscreenEnabled;

  useEffect(() => () => leaveNativeFullscreen(), []);

  const toggleNativeFullscreen = (): void => {
    if (document.fullscreenElement === null) {
      document.documentElement.requestFullscreen().catch(() => {});
    } else {
      leaveNativeFullscreen();
    }
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    if (chordOrTyping(event.nativeEvent)) {
      return;
    }
    switch (event.key) {
      case "+":
      case "=":
        event.preventDefault();
        zoom.zoomBy(ZOOM_STEP);
        break;
      case "-":
      case "_":
        event.preventDefault();
        zoom.zoomBy(1 / ZOOM_STEP);
        break;
      case "0":
        event.preventDefault();
        zoom.fit();
        break;
      case "1":
        event.preventDefault();
        zoom.actualSize();
        break;
      case "f":
        if (fullscreenEnabled) {
          event.preventDefault();
          toggleNativeFullscreen();
        }
        break;
      case "ArrowLeft":
      case "ArrowRight":
      case "ArrowUp":
      case "ArrowDown":
        event.preventDefault();
        panForArrow(event.key, zoom.pan);
        break;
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
        <TooltipHint content={<ShortcutHint id="diagram.zoomOut" />}>
          <Button
            variant="ghost"
            size="icon-sm"
            className={cn("rounded-full", GLASS_MUTED)}
            aria-label="Zoom out"
            onClick={() => zoom.zoomBy(1 / ZOOM_STEP)}
          >
            <Minus />
          </Button>
        </TooltipHint>
        <span className="w-12 text-center text-xs text-text-muted tabular-nums">
          {view === null ? "" : zoomLabel(view.scale)}
        </span>
        <TooltipHint content={<ShortcutHint id="diagram.zoomIn" />}>
          <Button
            variant="ghost"
            size="icon-sm"
            className={cn("rounded-full", GLASS_MUTED)}
            aria-label="Zoom in"
            onClick={() => zoom.zoomBy(ZOOM_STEP)}
          >
            <Plus />
          </Button>
        </TooltipHint>
        <span aria-hidden="true" className={GLASS_DIVIDER} />
        <TooltipHint content={<ShortcutHint id="diagram.fit" />}>
          <Button
            variant="ghost"
            size="sm"
            className={cn("rounded-full", GLASS_MUTED)}
            onClick={() => zoom.fit()}
          >
            Fit
          </Button>
        </TooltipHint>
        <TooltipHint content={<ShortcutHint id="diagram.actualSize" />}>
          <Button
            variant="ghost"
            size="sm"
            className={cn("rounded-full", GLASS_MUTED)}
            onClick={() => zoom.actualSize()}
          >
            100%
          </Button>
        </TooltipHint>
        {fullscreenEnabled && (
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
                className={cn("rounded-full", GLASS_MUTED)}
                aria-label={nativeFullscreen ? "Leave full screen" : "Enter full screen"}
                onClick={() => toggleNativeFullscreen()}
              >
                {nativeFullscreen ? <Minimize /> : <Maximize />}
              </Button>
            </TooltipHint>
          </>
        )}
      </div>
    </div>
  );
}
