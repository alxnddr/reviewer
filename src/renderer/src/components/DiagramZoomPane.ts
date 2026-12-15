import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type Dispatch,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  type SetStateAction,
} from "react";
import {
  actualSizeView,
  CLICK_SLOP,
  fitView,
  holdView,
  PAN_STEP,
  panBy,
  paneCenter,
  pastFit,
  pressTravel,
  settleView,
  wheelIntent,
  wheelPanDelta,
  wheelZoomFactor,
  ZOOM_STEP,
  zoomAt,
  type Frame,
  type Size,
  type View,
} from "@/lib/diagram-view";

type Surface = "inline" | "full";

type Point = { x: number; y: number };

type Press = { pointer: number; at: Point; start: Point; far: number; drags: boolean };

type PaneHandler = (event: ReactPointerEvent<HTMLDivElement>) => void;

type PointerHandlers = {
  onPointerDown: PaneHandler;
  onPointerMove: PaneHandler;
  onPointerUp: PaneHandler;
  onPointerCancel: PaneHandler;
};

export type ZoomPane = {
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
  pointer: PointerHandlers;
};

type Placement = { width: number; height: number; transform: string };

function usePaneSize(paneRef: RefObject<HTMLDivElement | null>): Size | null {
  const [size, setSize] = useState<Size | null>(null);
  // Layout box, not getBoundingClientRect: a popup's open transform would read the pane small.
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

function resolveView(current: View | "fit", natural: Size, pane: Size, frame: Frame): View {
  return current === "fit"
    ? fitView(natural, pane, frame)
    : holdView(current, natural, pane, frame);
}

type WheelOptions = {
  paneRef: RefObject<HTMLDivElement | null>;
  viewport: Size | null;
  natural: Size;
  frame: Frame;
  surface: Surface;
  setChosen: Dispatch<SetStateAction<View | "fit">>;
};

function useWheelZoom({ paneRef, viewport, natural, frame, surface, setChosen }: WheelOptions) {
  // Native and non-passive (React's onWheel is passive) so a pinch can be kept from scrolling the page.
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
  }, [paneRef, natural, viewport, frame, surface, setChosen]);
}

type PressPan = { dragging: boolean; travels: RefObject<number[]>; pointer: PointerHandlers };

function usePressPan(drags: boolean, pan: (dx: number, dy: number) => void): PressPan {
  const [dragging, setDragging] = useState(false);
  const press = useRef<Press | null>(null);
  const travels = useRef<number[]>([]);

  const endPress = (travel: number): void => {
    press.current = null;
    setDragging(false);
    travels.current = [...travels.current, travel].slice(-2);
  };

  const pointer: PointerHandlers = {
    onPointerDown: (event) => {
      if (event.button !== 0) {
        return;
      }
      const start = { x: event.clientX, y: event.clientY };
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

  return { dragging, travels, pointer };
}

export function useZoomPane(natural: Size, frame: Frame, surface: Surface): ZoomPane {
  const paneRef = useRef<HTMLDivElement>(null);
  const viewport = usePaneSize(paneRef);
  const [chosen, setChosen] = useState<View | "fit">("fit");
  useWheelZoom({ paneRef, viewport, natural, frame, surface, setChosen });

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
  const pan = (dx: number, dy: number): void => {
    step((current, pane) => panBy(current, dx, dy, natural, pane, frame));
  };
  const press = usePressPan(surface === "full" || zoomed, pan);

  return {
    paneRef,
    view,
    zoomed,
    fitted: chosen === "fit",
    dragging: press.dragging,
    zoomBy: (factor) => {
      step((current, pane) =>
        zoomAt(current, current.scale * factor, paneCenter(pane), natural, pane, frame),
      );
    },
    pan,
    fit: () => setChosen("fit"),
    actualSize: () => {
      step((current, pane) => actualSizeView(current, natural, pane, frame));
    },
    travels: press.travels,
    pointer: press.pointer,
  };
}

// Resized, not CSS-scaled: a scaled <img> of an SVG is rasterised at layout size and blurs.
export function placed(natural: Size, view: View): Placement {
  return {
    width: natural.width * view.scale,
    height: natural.height * view.scale,
    transform: `translate(${view.x}px, ${view.y}px)`,
  };
}

const ARROW_PAN: Partial<Record<string, readonly [number, number]>> = {
  ArrowLeft: [PAN_STEP, 0],
  ArrowRight: [-PAN_STEP, 0],
  ArrowUp: [0, PAN_STEP],
  ArrowDown: [0, -PAN_STEP],
};

export function applyZoomKey(key: string, zoom: ZoomPane, arrowsPan: boolean): boolean {
  switch (key) {
    case "+":
    case "=":
      zoom.zoomBy(ZOOM_STEP);
      return true;
    case "-":
    case "_":
      zoom.zoomBy(1 / ZOOM_STEP);
      return true;
    case "0":
      zoom.fit();
      return true;
    case "1":
      zoom.actualSize();
      return true;
  }
  const arrow = ARROW_PAN[key];
  if (arrow === undefined || !arrowsPan) {
    return false;
  }
  zoom.pan(arrow[0], arrow[1]);
  return true;
}
