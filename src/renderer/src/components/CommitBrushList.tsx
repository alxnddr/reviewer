import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type ReactElement,
  type ReactNode,
  type RefObject,
} from "react";
import { defaultRangeExtractor, useVirtualizer } from "@tanstack/react-virtual";
import type { LogEntry } from "../../../shared/git";
import { clamp } from "../../../shared/clamp";
import {
  RAIL_ACTIVE_ITEM,
  RAIL_LIST,
  RAIL_ROW_TALL_PX,
  RailNote,
  RailRow,
  RailRowMeta,
} from "@/components/rail";
import { TooltipHint } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { absoluteTime, shortAge } from "@/lib/relative-time";
import { useCoarseNow } from "@/lib/use-coarse-now";
import { brushContains, logEntryKey, type BrushAction, type BrushRange } from "@/lib/selection";
import { useReviewStore } from "@/stores/review";

const DRAG_SCROLL_MARGIN = 24;

const OVERSCAN = 8;

function rowDomId(index: number): string {
  return `commit-brush-option-${index}`;
}

function rowIndexAtPoint(x: number, y: number): number | null {
  const row = document.elementFromPoint(x, y)?.closest("[data-brush-index]");
  if (!(row instanceof HTMLElement) || row.dataset["brushIndex"] === undefined) {
    return null;
  }
  const index = Number(row.dataset["brushIndex"]);
  return Number.isInteger(index) ? index : null;
}

type CommitRowProps = {
  entry: LogEntry;
  index: number;
  selected: boolean;
  focused: boolean;
  now: Date;
  offset: number;
};

function CommitRow({ entry, index, selected, focused, now, offset }: CommitRowProps): ReactElement {
  const sub =
    entry.kind === "uncommitted" ? (
      "working tree"
    ) : (
      <>
        <span className="font-mono">{entry.commit.shortSha}</span>{" "}
        <span className="ml-1">{entry.commit.author}</span>
      </>
    );

  return (
    <RailRow
      role="option"
      id={rowDomId(index)}
      data-brush-index={index}
      aria-selected={selected}
      lines="two"
      selected={selected}
      quiet={false}
      className={cn("rounded-none", focused && RAIL_ACTIVE_ITEM)}
      style={{ position: "absolute", top: 0, left: 0, transform: `translateY(${offset}px)` }}
    >
      <span className="flex w-full min-w-0 items-center gap-1.5">
        {entry.kind === "uncommitted" ? (
          <TooltipHint
            side="right"
            align="center"
            content="Everything not yet committed — staged and unstaged, against HEAD"
          >
            <span className="min-w-0 flex-1 truncate">Uncommitted changes</span>
          </TooltipHint>
        ) : (
          <>
            <TooltipHint
              side="right"
              align="center"
              content={
                <div className="flex flex-col gap-0.5">
                  <span className="whitespace-pre-wrap">{entry.commit.subject}</span>
                  <span className="text-background/70">
                    {`${entry.commit.author}, ${absoluteTime(entry.commit.authoredAt)}`}
                  </span>
                </div>
              }
            >
              <span className="min-w-0 flex-1 truncate">{entry.commit.subject}</span>
            </TooltipHint>
            <RailRowMeta>{shortAge(entry.commit.authoredAt, now)}</RailRowMeta>
          </>
        )}
      </span>
      <span
        className={cn(
          "w-full min-w-0 truncate text-xs",
          selected ? "text-foreground/80" : "text-text-muted",
        )}
      >
        <span className="tabular-nums">{sub}</span>
      </span>
    </RailRow>
  );
}

type Point = { x: number; y: number };

type BrushDrag = {
  dragging: RefObject<boolean>;
  onPointerDown: (event: PointerEvent<HTMLDivElement>) => void;
  onPointerMove: (event: PointerEvent<HTMLDivElement>) => void;
  endDrag: () => void;
};

function useBrushDrag(listRef: RefObject<HTMLDivElement | null>): BrushDrag {
  const previewBrush = useReviewStore((state) => state.previewBrush);
  const commitBrush = useReviewStore((state) => state.commitBrush);
  const draggingRef = useRef(false);
  const dragPointRef = useRef<Point | null>(null);
  const dragScrollFrameRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (dragScrollFrameRef.current !== null) {
        cancelAnimationFrame(dragScrollFrameRef.current);
      }
    };
  }, []);

  const extendAtPoint = (x: number, y: number): void => {
    const index = rowIndexAtPoint(x, y);
    if (index !== null) {
      previewBrush({ type: "extend", index });
    }
  };

  const dragScrollStep = (): void => {
    dragScrollFrameRef.current = null;
    const list = listRef.current;
    const point = dragPointRef.current;
    if (!draggingRef.current || list === null || point === null) {
      return;
    }
    const rect = list.getBoundingClientRect();
    const pastTop = rect.top + DRAG_SCROLL_MARGIN - point.y;
    const pastBottom = point.y - (rect.bottom - DRAG_SCROLL_MARGIN);
    const overshoot = Math.max(pastTop, pastBottom);
    if (overshoot <= 0) {
      return;
    }
    const step = clamp(overshoot / 2, 2, 24);
    list.scrollTop += pastTop > 0 ? -step : step;
    const clampedY = clamp(point.y, rect.top + 4, rect.bottom - 4);
    extendAtPoint(point.x, clampedY);
    dragScrollFrameRef.current = requestAnimationFrame(dragScrollStep);
  };

  const onPointerDown = (event: PointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0) {
      return;
    }
    const index = rowIndexAtPoint(event.clientX, event.clientY);
    if (index === null) {
      return;
    }
    draggingRef.current = true;
    dragPointRef.current = { x: event.clientX, y: event.clientY };
    listRef.current?.setPointerCapture(event.pointerId);
    previewBrush(event.shiftKey ? { type: "extend", index } : { type: "set", index });
  };

  const onPointerMove = (event: PointerEvent<HTMLDivElement>): void => {
    if (!draggingRef.current) {
      return;
    }
    dragPointRef.current = { x: event.clientX, y: event.clientY };
    extendAtPoint(event.clientX, event.clientY);
    if (dragScrollFrameRef.current === null) {
      dragScrollFrameRef.current = requestAnimationFrame(dragScrollStep);
    }
  };

  const endDrag = (): void => {
    if (draggingRef.current) {
      draggingRef.current = false;
      dragPointRef.current = null;
      commitBrush();
    }
  };

  return { dragging: draggingRef, onPointerDown, onPointerMove, endDrag };
}

function brushKeyAction(key: string, shift: boolean, last: number): BrushAction | null {
  switch (key) {
    case "ArrowDown":
      return { type: "step", direction: 1, extend: shift };
    case "ArrowUp":
      return { type: "step", direction: -1, extend: shift };
    case "Home":
      return shift ? { type: "extend", index: 0 } : { type: "set", index: 0 };
    case "End":
      return shift ? { type: "extend", index: last } : { type: "set", index: last };
    default:
      return null;
  }
}

type CommitBrushListProps = {
  entries: LogEntry[];
  brush: BrushRange | null;
  foot: ReactNode;
  emptyMessage: ReactNode;
};

export function CommitBrushList({
  entries,
  brush,
  foot,
  emptyMessage,
}: CommitBrushListProps): ReactElement {
  const applyBrush = useReviewStore((state) => state.applyBrush);

  const listRef = useRef<HTMLDivElement>(null);
  const drag = useBrushDrag(listRef);

  const now = useCoarseNow();

  const focusIndex = brush?.focus ?? null;
  const [cursorIndex, setCursorIndex] = useState<number | null>(null);
  const currentIndex = focusIndex ?? cursorIndex;

  const virtualizer = useVirtualizer({
    count: entries.length,
    getScrollElement: () => listRef.current,
    estimateSize: () => RAIL_ROW_TALL_PX,
    overscan: OVERSCAN,
    // Keep the focus row mounted: aria-activedescendant must resolve to an element.
    rangeExtractor: useCallback(
      (range: { startIndex: number; endIndex: number; overscan: number; count: number }) => {
        const rendered = defaultRangeExtractor(range);
        return currentIndex === null || rendered.includes(currentIndex)
          ? rendered
          : [...rendered, currentIndex].toSorted((a, b) => a - b);
      },
      [currentIndex],
    ),
  });

  useEffect(() => {
    if (focusIndex !== null && !drag.dragging.current) {
      virtualizer.scrollToIndex(focusIndex, { align: "auto" });
    }
  }, [focusIndex, virtualizer, drag.dragging]);

  if (entries.length === 0) {
    return <RailNote>{emptyMessage}</RailNote>;
  }

  const items = virtualizer.getVirtualItems();

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    const action = brushKeyAction(event.key, event.shiftKey, entries.length - 1);
    if (action !== null) {
      event.preventDefault();
      applyBrush(action);
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div
        ref={listRef}
        role="listbox"
        aria-label="Commits"
        aria-multiselectable="true"
        aria-activedescendant={currentIndex === null ? undefined : rowDomId(currentIndex)}
        tabIndex={0}
        onFocus={() => {
          if (focusIndex === null && cursorIndex === null) {
            setCursorIndex(0);
          }
        }}
        onBlur={() => setCursorIndex(null)}
        onPointerDown={drag.onPointerDown}
        onPointerMove={drag.onPointerMove}
        onPointerUp={drag.endDrag}
        onPointerCancel={drag.endDrag}
        onKeyDown={onKeyDown}
        className={cn("min-h-0 flex-1 overflow-y-auto", RAIL_LIST)}
      >
        <div
          role="presentation"
          className="relative w-full"
          style={{ height: virtualizer.getTotalSize() }}
        >
          {items.map((item) => {
            const entry = entries[item.index];
            return entry === undefined ? null : (
              <CommitRow
                key={logEntryKey(entry)}
                entry={entry}
                index={item.index}
                offset={item.start}
                selected={brush !== null && brushContains(brush, item.index)}
                focused={currentIndex === item.index}
                now={now}
              />
            );
          })}
        </div>
      </div>
      {foot}
    </div>
  );
}
