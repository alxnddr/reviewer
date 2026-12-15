export type Size = { width: number; height: number };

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

export const INLINE_MAX_HEIGHT = 520;

export function inlineScale(natural: Size, column: number, maxHeight: number): number {
  return Math.min(1, column / natural.width, maxHeight / natural.height);
}

export function inlineSize(natural: Size, column: number, maxHeight: number): Size {
  const scale = inlineScale(natural, column, maxHeight);
  return { width: natural.width * scale, height: natural.height * scale };
}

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

export function fitScale(content: Size, viewport: Size, frame: Frame = VIEWER_FRAME): number {
  const room = (extent: number): number => Math.max(extent - 2 * frame.padding, 1);
  return Math.min(
    room(viewport.width) / content.width,
    room(viewport.height) / content.height,
    frame.maxFit,
  );
}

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

function centered(content: Size, viewport: Size, scale: number): View {
  return {
    scale,
    x: (viewport.width - content.width * scale) / 2,
    y: (viewport.height - content.height * scale) / 2,
  };
}

export function fitView(content: Size, viewport: Size, frame: Frame = VIEWER_FRAME): View {
  return centered(content, viewport, fitScale(content, viewport, frame));
}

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

export function pastFit(
  view: View,
  content: Size,
  viewport: Size,
  frame: Frame = VIEWER_FRAME,
): boolean {
  return view.scale > fitScale(content, viewport, frame) * (1 + 1e-9);
}

export function settleView(
  view: View,
  content: Size,
  viewport: Size,
  frame: Frame = VIEWER_FRAME,
): View | "fit" {
  return !frame.belowFit && !pastFit(view, content, viewport, frame) ? "fit" : view;
}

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

export function paneCenter(viewport: Size): { x: number; y: number } {
  return { x: viewport.width / 2, y: viewport.height / 2 };
}

export function actualSizeView(
  view: View,
  content: Size,
  viewport: Size,
  frame: Frame = VIEWER_FRAME,
): View {
  return zoomAt(view, 1, paneCenter(viewport), content, viewport, frame);
}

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

const DELTA_PIXELS = [1, 16, 400] as const;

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

export function pressTravel(
  farthest: number,
  start: { x: number; y: number },
  now: { x: number; y: number },
): number {
  return Math.max(farthest, Math.hypot(now.x - start.x, now.y - start.y));
}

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
  return { dx: 0 - deltaX * unit, dy: 0 - deltaY * unit };
}

export function zoomLabel(scale: number): string {
  return `${Math.round(scale * 100)}%`;
}
