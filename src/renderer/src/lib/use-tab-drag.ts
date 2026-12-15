import { useRef, useState, type PointerEvent, type RefObject } from "react";
import { clamp } from "../../../shared/clamp";
import { useReviewStore, type TabStop } from "@/stores/review";

const DRAG_THRESHOLD_PX = 4;

type DragState = {
  stop: TabStop;
  pointerId: number;
  originX: number;
  index: number;
  widths: number[];
  gap: number;
};

type TabDrag = { stop: TabStop; offset: number };

type DragStep = { index: number; widths: number[]; travelled: number };

type TabDragHandlers = {
  drag: TabDrag | null;
  onPointerDown: (event: PointerEvent<HTMLDivElement>, stop: TabStop, domId: string) => void;
  onPointerMove: (event: PointerEvent<HTMLDivElement>) => void;
  onPointerUp: (event: PointerEvent<HTMLDivElement>) => void;
};

export function moved<T>(items: T[], from: number, to: number): T[] {
  const next = [...items];
  const [item] = next.splice(from, 1);
  if (item !== undefined) {
    next.splice(to, 0, item);
  }
  return next;
}

function dragStep(state: DragState, offset: number): DragStep {
  let { index, widths } = state;
  let travelled = offset;
  for (;;) {
    const next = widths[index + 1];
    const previous = widths[index - 1];
    if (next !== undefined && travelled > (next + state.gap) / 2) {
      widths = moved(widths, index, index + 1);
      travelled -= next + state.gap;
      index += 1;
    } else if (previous !== undefined && travelled < -(previous + state.gap) / 2) {
      widths = moved(widths, index, index - 1);
      travelled += previous + state.gap;
      index -= 1;
    } else {
      return { index, widths, travelled };
    }
  }
}

function tabGap(rects: DOMRect[]): number {
  const first = rects[0];
  const second = rects[1];
  return first !== undefined && second !== undefined ? second.left - first.right : -1;
}

export function useTabDrag(
  stripRef: RefObject<HTMLDivElement | null>,
  select: (stop: TabStop) => void,
): TabDragHandlers {
  const reorderTabs = useReviewStore((state) => state.reorderTabs);
  const dragRef = useRef<DragState | null>(null);
  const [drag, setDrag] = useState<TabDrag | null>(null);

  const onPointerDown = (
    event: PointerEvent<HTMLDivElement>,
    stop: TabStop,
    domId: string,
  ): void => {
    const onClose =
      event.target instanceof Element && event.target.closest("[data-tab-close]") !== null;
    if (event.button !== 0 || onClose) {
      return;
    }
    select(stop);
    const strip = stripRef.current;
    const elements = strip === null ? [] : [...strip.querySelectorAll<HTMLElement>("[data-tab]")];
    const index = elements.findIndex((tab) => tab.id === domId);
    if (index === -1 || elements.length < 2) {
      return;
    }
    const rects = elements.map((tab) => tab.getBoundingClientRect());
    const gap = tabGap(rects);
    if (gap < 0) {
      return;
    }
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = {
      stop,
      pointerId: event.pointerId,
      originX: event.clientX,
      index,
      widths: rects.map((rect) => rect.width),
      gap,
    };
  };

  const onPointerMove = (event: PointerEvent<HTMLDivElement>): void => {
    const state = dragRef.current;
    if (state === null || event.pointerId !== state.pointerId) {
      return;
    }
    const offset = event.clientX - state.originX;
    if (drag === null && Math.abs(offset) < DRAG_THRESHOLD_PX) {
      return;
    }
    const step = dragStep(state, offset);
    if (step.index !== state.index) {
      const stops = useReviewStore.getState().tabs;
      reorderTabs(moved(stops, state.index, clamp(step.index, 0, stops.length - 1)));
      state.originX = event.clientX - step.travelled;
      state.index = step.index;
      state.widths = step.widths;
    }
    setDrag({ stop: state.stop, offset: event.clientX - state.originX });
  };

  const onPointerUp = (event: PointerEvent<HTMLDivElement>): void => {
    const state = dragRef.current;
    if (state === null || event.pointerId !== state.pointerId) {
      return;
    }
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    dragRef.current = null;
    setDrag(null);
  };

  return { drag, onPointerDown, onPointerMove, onPointerUp };
}
