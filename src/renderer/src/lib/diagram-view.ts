import { clamp } from "../../../shared/clamp";

export type Size = { width: number; height: number };

function positiveSize(width: number | undefined, height: number | undefined): Size | null {
  return width !== undefined &&
    height !== undefined &&
    Number.isFinite(width) &&
    Number.isFinite(height) &&
    width > 0 &&
    height > 0
    ? { width, height }
    : null;
}

export function svgSize(svg: string): Size | null {
  const root = /<svg\b[^>]*>/u.exec(svg)?.[0] ?? "";
  const read = (name: string): number | undefined => {
    const value = new RegExp(`\\s${name}="(\\d+(?:\\.\\d+)?)(?:px)?"`, "u").exec(root)?.[1];
    return value === undefined ? undefined : Number(value);
  };
  const attributes = positiveSize(read("width"), read("height"));
  if (attributes !== null) {
    return attributes;
  }
  const box = /\sviewBox="([^"]*)"/u
    .exec(root)?.[1]
    ?.trim()
    .split(/[\s,]+/u)
    .map(Number);
  return box?.length === 4 ? positiveSize(box[2], box[3]) : null;
}

export const INLINE_MAX_HEIGHT = 520;

// Sized by CSS alone so the box is its final height in the first layout, which the doc page's scroll restore needs.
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

export type View = { scale: number; x: number; y: number };

type Point = { x: number; y: number };

export const ZOOM_STEP = 1.25;

export const MAX_SCALE = 8;

export const MAX_FIT_SCALE = 2;

export const VIEWER_PADDING = 56;

export const KEEP_VISIBLE = 64;

export const PAN_STEP = 64;

export type Frame = {
  padding: number;
  maxFit: number;
  belowFit: boolean;
  bound: "keep" | "fill";
};

export const VIEWER_FRAME: Frame = {
  padding: VIEWER_PADDING,
  maxFit: MAX_FIT_SCALE,
  belowFit: true,
  bound: "keep",
};

export const INLINE_FRAME: Frame = { padding: 0, maxFit: 1, belowFit: false, bound: "fill" };

export type Pane = { content: Size; viewport: Size; frame: Frame };

export function fitScale({ content, viewport, frame }: Pane): number {
  const room = (extent: number): number => Math.max(extent - 2 * frame.padding, 1);
  return Math.min(
    room(viewport.width) / content.width,
    room(viewport.height) / content.height,
    frame.maxFit,
  );
}

export function scaleLimits(pane: Pane): { min: number; max: number } {
  const fit = fitScale(pane);
  const { frame } = pane;
  return { min: frame.belowFit ? Math.min(fit, 1) / 2 : fit, max: Math.max(MAX_SCALE, fit) };
}

function centered(content: Size, viewport: Size, scale: number): View {
  return {
    scale,
    x: (viewport.width - content.width * scale) / 2,
    y: (viewport.height - content.height * scale) / 2,
  };
}

export function fitView(pane: Pane): View {
  return centered(pane.content, pane.viewport, fitScale(pane));
}

export function constrain(view: View, { content, viewport, frame }: Pane): View {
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

export function holdView(view: View, pane: Pane): View {
  const limits = scaleLimits(pane);
  return constrain({ ...view, scale: clamp(view.scale, limits.min, limits.max) }, pane);
}

export function pastFit(view: View, pane: Pane): boolean {
  return view.scale > fitScale(pane) * (1 + 1e-9);
}

export function settleView(view: View, pane: Pane): View | "fit" {
  return !pane.frame.belowFit && !pastFit(view, pane) ? "fit" : view;
}

export function zoomAt(view: View, scale: number, point: Point, pane: Pane): View {
  const limits = scaleLimits(pane);
  const next = clamp(scale, limits.min, limits.max);
  const ratio = next / view.scale;
  return constrain(
    {
      scale: next,
      x: point.x - (point.x - view.x) * ratio,
      y: point.y - (point.y - view.y) * ratio,
    },
    pane,
  );
}

export function paneCenter(viewport: Size): Point {
  return { x: viewport.width / 2, y: viewport.height / 2 };
}

export function actualSizeView(view: View, pane: Pane): View {
  return zoomAt(view, 1, paneCenter(pane.viewport), pane);
}

export function panBy(view: View, dx: number, dy: number, pane: Pane): View {
  return constrain({ scale: view.scale, x: view.x + dx, y: view.y + dy }, pane);
}

const DELTA_PIXELS = [1, 16, 400] as const;

// A trackpad pinch arrives as a ctrlKey wheel with deltas of a few px; a mouse-wheel notch is ~100.
const PINCH_GAIN = 0.01;
const WHEEL_GAIN = 0.002;

export function wheelZoomFactor(deltaY: number, deltaMode: number, pinch: boolean): number {
  const pixels = deltaY * (DELTA_PIXELS[deltaMode as 0 | 1 | 2] ?? 1);
  return clamp(Math.exp(-pixels * (pinch ? PINCH_GAIN : WHEEL_GAIN)), 0.5, 2);
}

export function wheelZooms(event: { ctrlKey: boolean; metaKey: boolean }): boolean {
  return event.ctrlKey || event.metaKey;
}

export function wheelIntent(
  event: { ctrlKey: boolean; metaKey: boolean },
  surface: "inline" | "full",
): "zoom" | "pan" | "pass" {
  if (wheelZooms(event)) {
    return "zoom";
  }
  return surface === "full" ? "pan" : "pass";
}

export const CLICK_SLOP = 4;

export function pressTravel(farthest: number, start: Point, now: Point): number {
  return Math.max(farthest, Math.hypot(now.x - start.x, now.y - start.y));
}

// The browser's dblclick keeps the system double-click speed; this only vetoes presses that were drags.
export function doubleClickOpens(travels: readonly number[]): boolean {
  return travels.length >= 2 && travels.slice(-2).every((travel) => travel <= CLICK_SLOP);
}

export function escapeIntent(nativeFullscreen: boolean): "leaveFullscreen" | "back" {
  return nativeFullscreen ? "leaveFullscreen" : "back";
}

export function wheelPanDelta(
  deltaX: number,
  deltaY: number,
  deltaMode: number,
): { dx: number; dy: number } {
  const unit = DELTA_PIXELS[deltaMode as 0 | 1 | 2] ?? 1;
  // `0 -` so a zero delta stays 0, not -0.
  return { dx: 0 - deltaX * unit, dy: 0 - deltaY * unit };
}

export function zoomLabel(scale: number): string {
  return `${Math.round(scale * 100)}%`;
}
