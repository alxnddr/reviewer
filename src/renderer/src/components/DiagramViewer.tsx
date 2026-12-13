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

// A drawn diagram in the reading column, and the full-window view it opens in — one shell for
// both engines (`MermaidDiagram`, `document/ReladrawDiagram`), which hand in the drawing and its
// natural size and nothing else. Every number is `lib/diagram-view.ts`'s; this file only measures
// a pane, listens, and writes the answer into a style. Both panes are one hook (`useZoomPane`)
// over a different `Frame`, so a zoom in the column and a zoom in the full view are the same
// arithmetic held to different bounds.
//
// ── In the column ───────────────────────────────────────────────────────────────────────
// The drawing stands in a box whose size is pure CSS (`inlineBox`: a width of `min(room, Npx)`, the room being the column or, in the overview body, the pane
// and an aspect ratio), so it fits the column, never grows past its natural size and stays under
// `INLINE_MAX_HEIGHT` — and is its final height in the first layout, which the overview's scroll
// return needs (`lib/diagram-view.ts` says why it is not measured). Zooming never touches the box:
// it changes what the box shows, so a pinch cannot move a line of the prose round it. Unzoomed,
// the drawing fills the box by CSS alone, exactly as before the column could zoom; the pane is
// measured, but only a zoom reads the measurement.
//
// The box is a live pane. A pinch, or ⌘ and the wheel, zooms about the pointer (and stops at the
// fit: `INLINE_FRAME`); once zoomed past the fit a drag pans, held so no gap opens at the box's
// edge, and at the fit a drag does nothing, so selecting the paragraph beside a diagram never
// shoves it. **A plain scroll is never taken** — not preventDefault-ed, not read — so the
// overview scrolls past a diagram as past a paragraph (`wheelIntent`'s "pass"; the reason is on
// that function). This is the one place the column parts from the full view, where a scroll pans.
// The wheel listener is still non-passive, because a pinch must be stopped from reaching the page;
// the cost is that Chromium asks the main thread before scrolling a wheel that starts over a
// diagram, which is a frame of latency on a busy thread and was judged the price of a pinch.
//
// A double-click opens the full view, and so does Enter on the focused diagram. A single click
// used to open it (the box was the dialog's trigger button) and no longer does: on a zoomed
// diagram a press is the start of a drag, and a click that also opened a window would fire on
// the end of every drag. The browser's `dblclick` keeps the reader's own double-click speed; a
// pair of presses either of which travelled past `CLICK_SLOP` is a drag and opens nothing
// (`doubleClickOpens`). A small toolbar in the corner — zoom out, the zoom, zoom in, fit, full
// window — shows on hover and on keyboard focus, so it is there for the reader about to use it
// and absent for the one reading; it is an opaque slab (`POPOVER_SURFACE`) and not glass, since
// it comes and goes with the pointer (`index.css`'s rule for which surfaces are glass).
//
// The column's keys (+ − 0 1, the arrows once zoomed, Enter) are read by a handler on the pane,
// so they fire only while the diagram itself has focus, and under `shortcutBlocked` like every
// key on the page. None of them is a window shortcut's key (`o`, j/k, n/p, r, e), so focusing a
// diagram takes nothing from the page; and the arrows are left to scroll the page until the
// diagram is zoomed, so tabbing onto one does not cost the reader their arrow keys either.
//
// ── The full-window view ────────────────────────────────────────────────────────────────
// Base UI's dialog, kept for its focus trap, its Esc and the `modalOpen` guard every window
// shortcut reads, but restyled as `ui/dialog.tsx`'s `full` surface: the whole window edge to edge,
// title bar and tab strip included, on the opaque page background (both engines are themed for
// that background — mermaid writes it behind every edge label, reladraw paints it as the
// picture's own ground). It replaced a glass dialog at 94% of the window, which framed the diagram
// in a sliver of blurred review that was neither the page nor the diagram. Zoom is a pinch or ⌘
// and the wheel, about the pointer, the toolbar's buttons, or + − 0 1; pan is a scroll — two
// fingers on the trackpad, either axis, or a mouse wheel — a drag or the arrows. Scroll pans here
// because it does in every Mac viewer (Preview, Maps, Figma): a first cut zoomed on every wheel,
// which made the platform's commonest gesture a zoom and a horizontal swipe nothing.
//
// One glass island floats bottom-centre, in the recipe the overview's island and the comment
// stepper share (the same `data-glass` pill, `GLASS_PRIMARY` for the way back and `GLASS_DIVIDER`
// between classes of action — the recipe the diff's old "← Back to overview" pill set): "← Back", then
// the zoom controls, then native full screen. One island and not a Back pill of its own: two
// pills along the bottom would compete for the same glance, and the top-left corner, where a
// back button usually goes, holds the window's traffic lights now that the view covers the title
// bar. The ways back are that button, Esc, and closing the tab.
//
// **Going back puts the reader exactly where they were.** The overview is never unmounted under
// the view, so its scroll position is simply untouched, and nothing on the way in or out scrolls
// it: Base UI's scroll lock styles `<html>`/`<body>`, which are not the overview's scroller (an
// inner `overflow-y-auto`); focus enters on the view's own pane, inside a fixed popup; and on
// close Base UI returns focus with `preventScroll: true` to the element focused before — the
// column's diagram, which the double-click or the Enter had already focused.
//
// **Native full screen**, from the toolbar or `f`. The main window is `titleBarStyle:
// "hiddenInset"` and left `fullscreenable` (Electron's default; `main/menu.ts` already offers the
// window's own Toggle Full Screen), and no permission handler refuses `fullscreen`, so the
// Fullscreen API works and takes the window into its own Space. It is asked of
// `document.documentElement`, not of the view's element: the view already covers the window, and
// an element in full screen is drawn in the top layer, above every portal — the toolbar's
// tooltips, the `?` sheet — which would then open invisibly behind it. Esc is explicit about the
// order (`escapeIntent`): while the window is in native full screen the first Esc only leaves it
// and the view stays; the next goes back. Chromium normally consumes that first Esc itself before
// the page sees it; the dialog's `onOpenChange` vetoes the close for the press that does arrive.
// Going back by the button, or by the view unmounting any other way (⌘W), leaves native full
// screen too, so a reader is never left in a full-screen window with no diagram in it. A window
// put in full screen by the OS (the green button) is not the view's to leave: it has no
// `fullscreenElement`, so Esc goes back and the window stays where the reader put it. Entering
// and leaving resizes the window, so the overview under the view reflows twice; its scroll
// position is the browser's to keep across that, as it is across any window resize.
//
// ── Both ────────────────────────────────────────────────────────────────────────────────
// The drawing is resized, not scaled: the content box is `natural × scale` wide and tall, and
// only the offset is a transform. A CSS `scale()` over an `<img>` of an SVG is rasterized at the
// layout size and then magnified — a blur at 400% — while a box laid out at 400% has the browser
// draw the vector at that size. Mermaid's inline SVG is crisp either way; reladraw's image is not.
//
// The state (the view, the measured pane, a drag) lives in these components and nowhere else:
// in the column for as long as the diagram is mounted, and in the full view only while it is
// open — the dialog mounts it on opening, so every opening starts from fit and nothing survives
// the close. That is why a figure stays stateless (`document/figures.test.ts`): the state is the
// frame's, and the figure only names what to put in it. The mermaid drawing is put in the full
// view as the same element `MermaidDiagram` drew inline — its one raw-markup site, rendered a
// second time while the view is open — never as a second insertion site (`MermaidDiagram.test.ts`
// holds that to one file).

type DiagramFrameProps = {
  /** The drawing's size as its engine drew it (`svgSize`), in CSS pixels. */
  natural: Size;
  /** The drawing, filling whatever box it is put in — the column's or the full view's. */
  children: ReactNode;
};

export function DiagramFrame({ natural, children }: DiagramFrameProps): ReactElement {
  const [open, setOpen] = useState(false);
  return (
    <Dialog
      open={open}
      onOpenChange={(next, details) => {
        // Esc's order (`escapeIntent`): out of native full screen first, back only from a window.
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

/** Leaves native full screen, if the document is in it. A refusal (the window already on its way
 * out) leaves nothing to do, so it is swallowed rather than left unhandled. */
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

/** The pane's layout size, measured before the first paint and kept current. Measured as the
 * layout box (`clientWidth`/`clientHeight`, then a ResizeObserver's `contentRect`), never as
 * `getBoundingClientRect()`, which includes transforms: a popup that opens with a zoom (the glass
 * dialog this view replaced opened with `zoom-in-95`) reads 95% of the pane in its first frame,
 * and a ResizeObserver never fires again when only a transform changes — the pane would fit,
 * centre and bound the diagram in a box 5% too small for as long as it stayed open. The wheel
 * handler still reads the rect, and is right to: it wants the pointer's origin on screen,
 * transforms and all. */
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
    // `contentRect` is fractional where `clientWidth` rounds, so the column's fit — the drawing
    // filling its box exactly — is computed against the box layout actually drew.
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

/** A press on a pane, from pointerdown to pointerup: where the pointer was last (`at`, for the
 * drag's next step) and began (`start`), the farthest it has gone (`far`, for
 * `doubleClickOpens`), and whether it drags at all. Held in a ref, not read from state, so a
 * pointermove that arrives before the render the pointerdown asked for still knows. */
type Press = { pointer: number; at: Point; start: Point; far: number; drags: boolean };

/** The view the reader is looking at, in the pane as it is now: the fit, or what they chose held
 * to the pane (`holdView`). */
function resolveView(current: View | "fit", natural: Size, pane: Size, frame: Frame): View {
  return current === "fit"
    ? fitView(natural, pane, frame)
    : holdView(current, natural, pane, frame);
}

type ZoomPane = {
  paneRef: RefObject<HTMLDivElement | null>;
  /** The view in force, or null for the one render before the pane is measured. */
  view: View | null;
  /** Whether the reader has zoomed in past the fit. */
  zoomed: boolean;
  /** Whether the view is the fit, untouched — the column then draws by CSS alone. */
  fitted: boolean;
  dragging: boolean;
  zoomBy: (factor: number) => void;
  pan: (dx: number, dy: number) => void;
  fit: () => void;
  actualSize: () => void;
  /** The last presses' travel, oldest first, for `doubleClickOpens`. */
  travels: RefObject<number[]>;
  pointer: {
    onPointerDown: (event: ReactPointerEvent<HTMLDivElement>) => void;
    onPointerMove: (event: ReactPointerEvent<HTMLDivElement>) => void;
    onPointerUp: (event: ReactPointerEvent<HTMLDivElement>) => void;
    onPointerCancel: (event: ReactPointerEvent<HTMLDivElement>) => void;
  };
};

/** A pane the diagram zooms and pans in, under `frame`: its measurement, its view, its wheel, its
 * drag and the actions its keys and buttons call. `surface` decides what a plain scroll does
 * (`wheelIntent`): pans the full view, passes through the column. */
function useZoomPane(natural: Size, frame: Frame, surface: "inline" | "full"): ZoomPane {
  const paneRef = useRef<HTMLDivElement>(null);
  const viewport = usePaneSize(paneRef);
  // `fit` until the reader moves anything, so a resized pane refits a diagram nobody has
  // touched, and keeps the view of one they have.
  const [chosen, setChosen] = useState<View | "fit">("fit");
  const [dragging, setDragging] = useState(false);
  const press = useRef<Press | null>(null);
  const travels = useRef<number[]>([]);

  // Native and non-passive: React's `onWheel` is passive, and a wheel that zooms (or, full
  // window, pans) must not also scroll whatever is behind it. A wheel the column passes is left
  // entirely alone — no `preventDefault` — so the page scrolls.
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

  /** Applies `next` to the view in force, from a key, a button or a drag. */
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
      // The column drags only a zoomed diagram; at the fit a press is left to be the first half
      // of a double-click, and the page keeps its pointer.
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
    // A cancelled press was not a click.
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

/** The style that draws the diagram at `view`: resized to the scale, moved by a transform. */
function placed(natural: Size, view: View): { width: number; height: number; transform: string } {
  return {
    width: natural.width * view.scale,
    height: natural.height * view.scale,
    transform: `translate(${view.x}px, ${view.y}px)`,
  };
}

/** The diagram in the column: a box CSS sizes, zoomed and panned inside, with its corner toolbar. */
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
      // The arrows are the page's until there is something to pan: a reader who tabbed onto a
      // diagram has not asked to give up scrolling with them.
      case "ArrowLeft":
      case "ArrowRight":
      case "ArrowUp":
      case "ArrowDown":
        if (zoomed) {
          event.preventDefault();
          panForArrow(event.key, zoom.pan);
        }
        break;
      // No default: every other key is the page's.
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
          // Unzoomed, the box's CSS draws it (`size-full`); only a chosen view is written here.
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
        <span className="w-9 text-center text-[11px] text-text-muted tabular-nums">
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

/** An arrow shows more of the diagram on its side, so the drawing moves the other way. */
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

/** The full-window view: the pane, and the glass island with the way back. Mounted while the
 * view is open, and only then. */
function FullView({
  natural,
  onBack,
  children,
}: DiagramFrameProps & { onBack: () => void }): ReactElement {
  const zoom = useZoomPane(natural, VIEWER_FRAME, "full");
  const { view } = zoom;
  const nativeFullscreen = useSyncExternalStore(subscribeFullscreen, readFullscreen);
  // Read rather than assumed: false where the platform or an embedder refuses the API, and then
  // the button is not offered at all.
  const fullscreenEnabled = document.fullscreenEnabled;

  // However the view goes — Back, Esc from a window, ⌘W closing the tab under it — it takes
  // native full screen with it, since that was asked for from here.
  useEffect(() => () => leaveNativeFullscreen(), []);

  const toggleNativeFullscreen = (): void => {
    if (document.fullscreenElement === null) {
      document.documentElement.requestFullscreen().catch(() => {});
    } else {
      leaveNativeFullscreen();
    }
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    // `chordOrTyping`, not `shortcutBlocked`: these are the modal's own keys, and the modal
    // check would block them for the very sheet they belong to (`shortcut-guard.ts`).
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
      // No default: Esc is the dialog's (with `escapeIntent`'s veto), Tab the focus trap's, and
      // every other key nobody's.
    }
  };

  return (
    <div className="relative flex min-h-0 flex-1 flex-col" onKeyDown={onKeyDown}>
      <div
        ref={zoom.paneRef}
        // The pane is what keyboard focus lands on when the view opens (it is the first thing in
        // it that takes focus), so + − 0 1 and the arrows work without a click first.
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
