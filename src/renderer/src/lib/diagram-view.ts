// The geometry of a drawn diagram — how big it stands in the reading column, and how it zooms and
// pans there and in the full-window view — with no React and no DOM in it, so every number is
// tested under node. `components/DiagramViewer.tsx` is the effectful half: it measures a pane,
// listens for the wheel, the pointer and the keys, and writes what these functions return into a
// style.
//
// ── In the column ───────────────────────────────────────────────────────────────────────
// A diagram used to stand at the size its drawer chose, in a box that scrolled sideways: a wide
// flowchart was a strip the reader dragged through, and a tall one was a screen of its own. Now
// it **fits**: scaled down to the column's width, keeping its aspect ratio, never scaled *up*
// past its natural size (a three-box diagram blown up to the column reads as shouting), and held
// under `INLINE_MAX_HEIGHT` so one diagram cannot eat the screen. Detail that fitting shrinks is
// a pinch away in the box itself, or a double-click away in the full-window view.
//
// The box is sized by **CSS, not by a measured column**: `inlineBox` hands back
// `width: min(100%, Npx)` and an `aspect-ratio`, where N is the natural width already held to the
// height cap. Layout then performs exactly `inlineSize`'s arithmetic — the width is the smaller of
// the column, the natural width and the cap's width, and the height follows from the ratio —
// in the first layout pass, with no JavaScript between the mount and the final height. That is
// the property the overview's scroll return needs (`lib/scroll.ts`: a position in pixels is only
// right if every figure is its final height when it mounts — `MermaidDiagram`'s recall and
// `ReladrawDiagram`'s synchronous draw are the rest of that machinery). Measuring the column
// instead (a ResizeObserver, or a ref read in a layout effect) was the alternative and was
// refused: the first render would be at a guessed width, the page would change height under a
// reader who had just been put back on a paragraph, and every resize of the window would be a
// re-render of every diagram rather than a reflow. `inlineSize` stays as the function the CSS is
// tested against, so the two cannot disagree silently.
//
// Zooming in the column changes what the box *shows*, never the box: the box's size is this CSS
// whatever the zoom, so a pinch on a diagram cannot move the prose under it, and an unzoomed
// diagram is drawn by CSS alone. The pane *is* measured now (a ResizeObserver per diagram, for
// the zoom label and the gestures' arithmetic), which is the thing refused above — but only its
// second half comes back, and small: the box never waits on the measurement, so no first render
// is at a guessed size and no height changes; and a window resize re-renders each pane's few
// elements of chrome, not the drawing, which is handed in as the same element and so skipped.
//
// ── Zoomed, in either place ─────────────────────────────────────────────────────────────
// A `View` is a scale and an offset: a point `p` of the diagram (in its natural pixels) is drawn
// at `offset + scale · p` in the pane. Zooming about a point keeps that point under the cursor;
// panning moves the offset; and `constrain` holds the offset so the diagram cannot be lost. The
// same arithmetic serves two panes, which differ in four numbers — a `Frame`:
//
//   - **The full-window view** (`VIEWER_FRAME`). Fit is the whole diagram inside the pane with
//     `VIEWER_PADDING` round it, scaled up at most `MAX_FIT_SCALE` (a small diagram is made
//     readable, not enormous); the reader may zoom out past the fit; and `constrain` keeps at
//     least `KEEP_VISIBLE` px on screen on each axis (`bound: "keep"`), so a fling of the trackpad
//     cannot lose the drawing off an edge but can still push it aside.
//   - **The column** (`INLINE_FRAME`). The pane *is* the inline box, which already has the
//     drawing's aspect ratio and is never larger than natural size, so fit is the drawing filling
//     it exactly — no padding, never up. Zoom out stops at the fit (there is nothing smaller worth
//     showing inside a box that will not shrink), and `constrain` lets no gap open between the
//     drawing and the box's edge on an axis the drawing overfills, and centres it on one it does
//     not (`bound: "fill"`). At fit that pins the drawing on both axes, which is what makes a drag
//     on an unzoomed diagram do nothing rather than slide it around inside its own frame. Giving
//     the column `KEEP_VISIBLE` instead was the first thought and was refused for exactly that:
//     the box would show a diagram dragged three-quarters out of itself, in a page where the
//     reader was only trying to select a paragraph.
//
// 100% is natural size in both. Every function that depends on the pane takes the frame last,
// defaulting to the full view's, so it reads as it did before the column learned to zoom.
//
// ── Which gesture does what ─────────────────────────────────────────────────────────────
// The decisions the effectful half would otherwise make inline, kept here so they are tests:
// which wheel zooms, pans or is left alone (`wheelIntent` — in the column a plain scroll is the
// page's and is never taken), when a press counts as a click for the double-click that opens the
// full view rather than the end of a drag (`CLICK_SLOP`, `doubleClickOpens`), and what Esc does
// in the full view while the window is in native full screen (`escapeIntent`).
//
// **No pan/zoom library.** This module is the whole of what one would provide — about a hundred
// lines of arithmetic — and the app's rule for a dependency is that it must carry more than it
// costs (CLAUDE.md, "Decisions already made": no `tinykeys`, no `dnd-kit`, no fuzzy-search
// library). The candidates (`panzoom`, `@panzoom/panzoom`, `react-zoom-pan-pinch`) each own the
// DOM node they move — a transform they write behind React's back, listeners they attach — and
// each wants its own keyboard handling, which here belongs to `lib/shortcuts.ts`'s vocabulary.

export type Size = { width: number; height: number };

/** The natural size of a drawn SVG, in CSS pixels, read off its root element: the `width` and
 * `height` it states in plain pixels (reladraw writes these), else its `viewBox`'s extent
 * (mermaid writes `width="100%"` and carries its size in the viewBox). Null when the root says
 * neither, or says a size that is not positive — and then a diagram is drawn as it was before
 * fitting existed, at whatever size the browser gives it. */
export function svgSize(svg: string): Size | null {
  const root = /<svg\b[^>]*>/u.exec(svg)?.[0] ?? "";
  const read = (name: string): number | null => {
    const value = new RegExp(`\\s${name}="(\\d+(?:\\.\\d+)?)(?:px)?"`, "u").exec(root)?.[1];
    return value === undefined ? null : Number(value);
  };
  const width = read("width");
  const height = read("height");
  if (width !== null && height !== null && width > 0 && height > 0) {
    return { width, height };
  }
  const box = /\sviewBox="([^"]*)"/u
    .exec(root)?.[1]
    ?.trim()
    .split(/[\s,]+/u)
    .map(Number);
  const [, , boxWidth, boxHeight] = box ?? [];
  return box?.length === 4 &&
    boxWidth !== undefined &&
    boxHeight !== undefined &&
    Number.isFinite(boxWidth) &&
    Number.isFinite(boxHeight) &&
    boxWidth > 0 &&
    boxHeight > 0
    ? { width: boxWidth, height: boxHeight }
    : null;
}

/** The tallest a diagram stands in the reading column, in CSS pixels — about half a laptop
 * screen, so the prose around it is still on screen with it. A diagram taller than this is
 * scaled to fit within it (and narrows with it), and is read at size by zooming in its box or in
 * the full-window view. */
export const INLINE_MAX_HEIGHT = 520;

/** The scale a diagram is drawn at in a column `column` px wide: down to the column, down to the
 * height cap, and never up. */
export function inlineScale(natural: Size, column: number, maxHeight: number): number {
  return Math.min(1, column / natural.width, maxHeight / natural.height);
}

/** The size a diagram stands at in a column `column` px wide — what layout computes from
 * `inlineBox`'s style; kept as a function so that claim is a test. */
export function inlineSize(natural: Size, column: number, maxHeight: number): Size {
  const scale = inlineScale(natural, column, maxHeight);
  return { width: natural.width * scale, height: natural.height * scale };
}

/** The style that makes layout compute `inlineSize` at whatever width the room turns out to be:
 * the width is the smaller of the room and the natural width held to the height cap, the aspect
 * ratio gives the height, and equal inline margins centre it on its column — negative ones when
 * it is wider than the column, which is how a big diagram breaks out of the reading width.
 *
 * The room is `--diagram-room`, else the column (`100%`). The overview body sets it to its whole
 * pane less the column's padding (`[data-diagram-room]` in index.css), so a wide diagram there
 * uses the window's width instead of the ~720 px prose measure, centred on the page; inside a
 * list item, a callout or a quote it is reset to the column, because a diagram breaking out of a
 * box it sits in reads as a rendering fault. Everywhere else — a layer's description in its
 * section or above the diff — nothing sets it and a diagram stays in its column. Still pure CSS,
 * so the box is its final height in the first layout, which the scroll return needs. */
export function inlineBox(
  natural: Size,
  maxHeight: number,
): { width: string; aspectRatio: string; marginInline: string } {
  const capped = natural.width * Math.min(1, maxHeight / natural.height);
  const width = `min(var(--diagram-room, 100%), ${capped}px)`;
  return {
    width,
    aspectRatio: `${natural.width} / ${natural.height}`,
    marginInline: `calc((100% - ${width}) / 2)`,
  };
}

/** Where the diagram is drawn in a pane: `offset + scale · p` for a point `p` of it. */
export type View = { scale: number; x: number; y: number };

/** What one press of + or − (or a button) multiplies the scale by. */
export const ZOOM_STEP = 1.25;

/** The closest either pane zooms in: eight times natural size, past which a label is a blur of
 * one glyph and the reader has lost the diagram. Raised to the fit when a tiny diagram fits
 * larger than this. */
export const MAX_SCALE = 8;

/** Fit scales a small diagram up by at most this much: legible, not a poster. */
export const MAX_FIT_SCALE = 2;

/** The room fit leaves between the diagram and the full-window view's edge, in pane pixels. The
 * view covers the title bar, so its top-left corner holds the window's traffic lights (a 40 px
 * band), and its toolbar floats along the bottom (44 px tall, 12 px up): 56 clears both, where the
 * 94% dialog this view replaced needed only 24 and a fitted diagram would now sit under either. */
export const VIEWER_PADDING = 56;

/** How much of the diagram `constrain` keeps on screen on each axis, in pane pixels — enough to
 * grab and drag back. Less when the drawn diagram is itself smaller than this. */
export const KEEP_VISIBLE = 64;

/** How far an arrow key pans, in pane pixels. */
export const PAN_STEP = 64;

/** How a pane frames its diagram — the four numbers in which the column and the full-window view
 * differ (the header's "Zoomed, in either place"). */
export type Frame = {
  /** The room fit leaves round the diagram, in pane pixels. */
  padding: number;
  /** The most fit scales a diagram up. */
  maxFit: number;
  /** Whether the reader may zoom out past the fit. */
  belowFit: boolean;
  /** How panning is held: `keep` leaves `KEEP_VISIBLE` px on screen on each axis; `fill` lets no
   * gap open on an axis the drawing overfills and centres it on one it does not. */
  bound: "keep" | "fill";
};

/** The full-window view's frame. */
export const VIEWER_FRAME: Frame = {
  padding: VIEWER_PADDING,
  maxFit: MAX_FIT_SCALE,
  belowFit: true,
  bound: "keep",
};

/** The column's frame: the pane is the inline box, which the drawing fills exactly at fit. */
export const INLINE_FRAME: Frame = { padding: 0, maxFit: 1, belowFit: false, bound: "fill" };

/** The scale at which the whole diagram fits the pane with the frame's padding round it, never
 * more than its `maxFit`. A pane too small to hold the padding still gets a positive scale. */
export function fitScale(content: Size, viewport: Size, frame: Frame = VIEWER_FRAME): number {
  const room = (extent: number): number => Math.max(extent - 2 * frame.padding, 1);
  return Math.min(
    room(viewport.width) / content.width,
    room(viewport.height) / content.height,
    frame.maxFit,
  );
}

/** The range a scale is held to: out to half of whichever is smaller, the fit or natural size
 * (zooming out past the fit is how a reader sees the diagram small, but not to a speck) — or to
 * the fit itself, in a frame that does not go below it — and in to `MAX_SCALE` or the fit,
 * whichever is larger. */
export function scaleLimits(
  content: Size,
  viewport: Size,
  frame: Frame = VIEWER_FRAME,
): { min: number; max: number } {
  const fit = fitScale(content, viewport, frame);
  return { min: frame.belowFit ? Math.min(fit, 1) / 2 : fit, max: Math.max(MAX_SCALE, fit) };
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

/** The diagram at `scale`, centred in the pane. */
function centered(content: Size, viewport: Size, scale: number): View {
  return {
    scale,
    x: (viewport.width - content.width * scale) / 2,
    y: (viewport.height - content.height * scale) / 2,
  };
}

/** The whole diagram, centred — the view a pane opens on and `0` returns to. */
export function fitView(content: Size, viewport: Size, frame: Frame = VIEWER_FRAME): View {
  return centered(content, viewport, fitScale(content, viewport, frame));
}

/** `view` moved, if it must be, to the frame's bound: under `keep`, so at least `KEEP_VISIBLE` px
 * of the diagram (or all of it, when it is drawn smaller than that) stays inside the pane on each
 * axis; under `fill`, so no gap shows on an axis the drawing overfills and it is centred on an
 * axis it does not. */
export function constrain(
  view: View,
  content: Size,
  viewport: Size,
  frame: Frame = VIEWER_FRAME,
): View {
  const axis = (offset: number, drawn: number, pane: number): number => {
    if (frame.bound === "fill") {
      return drawn >= pane ? clamp(offset, pane - drawn, 0) : (pane - drawn) / 2;
    }
    const keep = Math.min(KEEP_VISIBLE, drawn, pane);
    return clamp(offset, keep - drawn, pane - keep);
  };
  return {
    scale: view.scale,
    x: axis(view.x, content.width * view.scale, viewport.width),
    y: axis(view.y, content.height * view.scale, viewport.height),
  };
}

/** `view` held to the pane as it is now — its scale to `scaleLimits`, its offset to `constrain` —
 * for when the pane has changed size under a view the reader chose: a column that widened past a
 * zoomed diagram's scale must not leave it smaller than its own box. */
export function holdView(
  view: View,
  content: Size,
  viewport: Size,
  frame: Frame = VIEWER_FRAME,
): View {
  const limits = scaleLimits(content, viewport, frame);
  return constrain(
    { ...view, scale: clamp(view.scale, limits.min, limits.max) },
    content,
    viewport,
    frame,
  );
}

/** Whether `view` is zoomed in past the fit — in the column, whether there is anything to drag or
 * to pan with the arrows. A hair of tolerance, because a view zoomed back out arrives at the fit
 * by multiplication and may miss it in the last bit. */
export function pastFit(
  view: View,
  content: Size,
  viewport: Size,
  frame: Frame = VIEWER_FRAME,
): boolean {
  return view.scale > fitScale(content, viewport, frame) * (1 + 1e-9);
}

/** What a pane remembers after the reader moves its view: `"fit"` when the view has come back to
 * the fit in a frame that cannot go below it (the column), else the view itself. Remembering
 * `"fit"` rather than a view that happens to equal it is what lets the column hand an unzoomed
 * diagram back to CSS (`inlineBox`), and lets a resized pane refit it instead of holding a scale
 * that was only ever the old fit. */
export function settleView(
  view: View,
  content: Size,
  viewport: Size,
  frame: Frame = VIEWER_FRAME,
): View | "fit" {
  return !frame.belowFit && !pastFit(view, content, viewport, frame) ? "fit" : view;
}

/** `view` zoomed to `scale` (held to `scaleLimits`) about `point`, a position in the pane: the
 * part of the diagram under the point stays under it. */
export function zoomAt(
  view: View,
  scale: number,
  point: { x: number; y: number },
  content: Size,
  viewport: Size,
  frame: Frame = VIEWER_FRAME,
): View {
  const limits = scaleLimits(content, viewport, frame);
  const next = clamp(scale, limits.min, limits.max);
  const ratio = next / view.scale;
  return constrain(
    {
      scale: next,
      x: point.x - (point.x - view.x) * ratio,
      y: point.y - (point.y - view.y) * ratio,
    },
    content,
    viewport,
    frame,
  );
}

/** The pane's centre, which the buttons and keys zoom about. */
export function paneCenter(viewport: Size): { x: number; y: number } {
  return { x: viewport.width / 2, y: viewport.height / 2 };
}

/** `view` at natural size, zoomed about the pane's centre — the 100% button and `1`. */
export function actualSizeView(
  view: View,
  content: Size,
  viewport: Size,
  frame: Frame = VIEWER_FRAME,
): View {
  return zoomAt(view, 1, paneCenter(viewport), content, viewport, frame);
}

/** `view` panned by a drag of `dx`, `dy` pane pixels, held to the frame's bound. */
export function panBy(
  view: View,
  dx: number,
  dy: number,
  content: Size,
  viewport: Size,
  frame: Frame = VIEWER_FRAME,
): View {
  return constrain({ scale: view.scale, x: view.x + dx, y: view.y + dy }, content, viewport, frame);
}

/** `WheelEvent.deltaMode`'s three units, as pixels: a line is about a line of text, a page about
 * a pane. */
const DELTA_PIXELS = [1, 16, 400] as const;

/** How much a pinch's delta zooms per pixel, and a wheel's. A trackpad pinch arrives as a wheel
 * event with `ctrlKey` set and small deltas (a few px a frame), a mouse wheel as large ones
 * (100 a notch), so the two get different gains: a notch is about one `ZOOM_STEP`, and a pinch
 * tracks the fingers. */
const PINCH_GAIN = 0.01;
const WHEEL_GAIN = 0.002;

/** What one zooming wheel event (`wheelZooms`) multiplies the scale by: below 1 to zoom out
 * (⌘-wheel moving down, or the fingers pinching together), above 1 to zoom in. Held to [½, 2] per event, so a
 * page-mode delta or a device that reports thousands cannot leap past the limits in one frame. */
export function wheelZoomFactor(deltaY: number, deltaMode: number, pinch: boolean): number {
  const pixels = deltaY * (DELTA_PIXELS[deltaMode as 0 | 1 | 2] ?? 1);
  return clamp(Math.exp(-pixels * (pinch ? PINCH_GAIN : WHEEL_GAIN)), 0.5, 2);
}

/** Whether a wheel event zooms rather than pans. A trackpad pinch arrives as a wheel with
 * `ctrlKey` set, and ⌘ held over a mouse wheel or a two-finger scroll is the reader asking to
 * zoom; every other wheel — the two-finger scroll that is a Mac trackpad's ordinary gesture, a
 * mouse wheel, a horizontal swipe — pans, as it does in Preview, Maps and Figma. The first cut
 * zoomed on every wheel, which turned the most common gesture on this platform into a zoom and
 * left a horizontal swipe doing nothing, with drag and the arrows the only ways to pan. */
export function wheelZooms(event: { ctrlKey: boolean; metaKey: boolean }): boolean {
  return event.ctrlKey || event.metaKey;
}

/** What a wheel over a diagram does. `pass` is the column's plain scroll: the listener neither
 * acts nor calls `preventDefault`, so the overview scrolls under the reader's fingers exactly as
 * if the diagram were a paragraph. That is the one place the column parts from the full view,
 * and it is not negotiable: a diagram is a third of a screen tall, and a reader scrolling a page
 * past one would otherwise be stopped dead whenever it slid under the pointer — the trap every
 * embedded map on the web is hated for. A zoomed diagram in the column is panned by a drag or the
 * arrows instead; the full view, which is nothing but the diagram, pans on the scroll as before. */
export function wheelIntent(
  event: { ctrlKey: boolean; metaKey: boolean },
  surface: "inline" | "full",
): "zoom" | "pan" | "pass" {
  if (wheelZooms(event)) {
    return "zoom";
  }
  return surface === "full" ? "pan" : "pass";
}

/** How far a press may travel, in CSS pixels, and still be a click. A double-click opens the
 * full view from the column, and on a zoomed diagram a drag is the other thing a press does: two
 * quick drags would otherwise read as a double-click (the browser fires `dblclick` for any two
 * presses that begin and end on the element, however far they moved between). Four pixels is
 * the jitter of a hand clicking a trackpad, and well under any drag meant as one. */
export const CLICK_SLOP = 4;

/** The farthest a press has travelled from where it began, given the farthest so far and the
 * pointer now — the farthest, not the last, so a drag that wanders back to its start is still a
 * drag. */
export function pressTravel(
  farthest: number,
  start: { x: number; y: number },
  now: { x: number; y: number },
): number {
  return Math.max(farthest, Math.hypot(now.x - start.x, now.y - start.y));
}

/** Whether a `dblclick` opens the full view: both of the presses that made it (`travels`, the
 * last two presses' `pressTravel`, oldest first) stayed within `CLICK_SLOP`. The browser's own
 * `dblclick` is kept for the timing — it honours the reader's double-click speed in System
 * Settings, which a timer here would not — and this only vetoes the ones that were drags. */
export function doubleClickOpens(travels: readonly number[]): boolean {
  return travels.length >= 2 && travels.slice(-2).every((travel) => travel <= CLICK_SLOP);
}

/** What Esc does in the full-window view. While the window is in native full screen (entered
 * from the view), the first Esc only leaves it and the view stays; the next goes back. The other
 * order — one Esc doing both — was refused: the window animating out of its Space and the view
 * closing in the same instant reads as the app having dropped the reader somewhere, and a reader
 * who wanted only the window back would have to find the diagram again. Chromium's exclusive-
 * access handling normally takes an Esc out of HTML full screen before the page sees it, which
 * gives the same order on its own; this is the decision for the press that does reach the page
 * (a build where it does not, or the frame in which the window is still leaving), so either way
 * the reader gets one step per press. */
export function escapeIntent(nativeFullscreen: boolean): "leaveFullscreen" | "back" {
  return nativeFullscreen ? "leaveFullscreen" : "back";
}

/** How far one panning wheel event moves the drawing, in pane pixels: the scroll's deltas in
 * the same units the zoom reads them, negated because a scroll down shows more of what is below,
 * so the drawing moves up — the way a page scrolls under the same fingers. Unclamped: `panBy`'s
 * `constrain` already keeps the diagram on screen however large a delta a device reports. */
export function wheelPanDelta(
  deltaX: number,
  deltaY: number,
  deltaMode: number,
): { dx: number; dy: number } {
  const unit = DELTA_PIXELS[deltaMode as 0 | 1 | 2] ?? 1;
  // `0 -` rather than a unary minus, so a zero delta stays `0` and never becomes `-0`.
  return { dx: 0 - deltaX * unit, dy: 0 - deltaY * unit };
}

/** The scale as a toolbar says it. */
export function zoomLabel(scale: number): string {
  return `${Math.round(scale * 100)}%`;
}
