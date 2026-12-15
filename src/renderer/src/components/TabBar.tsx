import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type ReactElement,
  type ReactNode,
  type RefObject,
} from "react";
import { PlusIcon, XIcon } from "lucide-react";
import { useShallow } from "zustand/react/shallow";
import { Button } from "@/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipHint,
  TooltipTrigger,
  TOOLTIP_DELAY_MS,
} from "@/components/ui/tooltip";
import { ShortcutHint } from "@/components/ui/kbd";
import { tabHint, tabNames, type TabSubject } from "@/lib/tab-name";
import { useOverflowing } from "@/lib/use-overflowing";
import { useScrollIntoViewById } from "@/lib/use-scroll-into-view";
import { px } from "@/lib/css-pixels";
import { narrowTabs } from "@/lib/tab-narrow";
import { cn } from "@/lib/utils";
import { clamp } from "../../../shared/clamp";
import type { SessionId } from "../../../shared/session";
import {
  activeTabStop,
  sameTabStop,
  useReviewStore,
  type SessionSlice,
  type TabStop,
} from "@/stores/review";

const DRAG_THRESHOLD_PX = 4;

const NARROW_TAB_PX = 76;

const TAB_CHROME_PX = 38;

function tabDomId(stop: TabStop): string {
  return `${stop.kind}-tab-${stop.id}`;
}

function moved<T>(items: T[], from: number, to: number): T[] {
  const next = [...items];
  const [item] = next.splice(from, 1);
  if (item !== undefined) {
    next.splice(to, 0, item);
  }
  return next;
}

function tabSubject(slice: SessionSlice): TabSubject {
  const review = slice.reviewOrigin;
  return {
    repoName: slice.repo.name,
    repoPath: slice.repo.path,
    title: review === null ? null : (slice.overview?.title ?? null),
    base: review?.base ?? null,
    head: review?.head ?? null,
    pr: review?.pr ?? null,
  };
}

function clippedInStrip(tab: HTMLElement): boolean {
  const strip = tab.closest('[role="tablist"]');
  if (strip === null) {
    return false;
  }
  const tabRect = tab.getBoundingClientRect();
  const stripRect = strip.getBoundingClientRect();
  return tabRect.left < stripRect.left || tabRect.right > stripRect.right;
}

const REVEAL_MS = 1200;

function useRevealedTab(): SessionId | null {
  const revealed = useReviewStore((state) => state.revealedSession);
  const [shown, setShown] = useState<{ id: SessionId; nonce: number } | null>(null);
  const seen = useRef(revealed?.nonce ?? null);

  useEffect(() => {
    if (revealed === null || revealed.nonce === seen.current) {
      return;
    }
    seen.current = revealed.nonce;
    setShown(revealed);
  }, [revealed]);

  useEffect(() => {
    if (shown === null) {
      return;
    }
    const timer = window.setTimeout(() => setShown(null), REVEAL_MS);
    return () => window.clearTimeout(timer);
  }, [shown]);

  return shown?.id ?? null;
}

function TabShell({
  domId,
  name,
  hint,
  active,
  focusStop,
  closeLabel,
  dragOffset,
  dragging,
  revealed,
  narrow,
  onActivate,
  onClose,
  onPointerDown,
}: {
  domId: string;
  name: string;
  hint: ReactNode;
  active: boolean;
  focusStop: boolean;
  closeLabel: string;
  dragOffset: number | null;
  revealed: boolean;
  dragging: boolean;
  narrow: boolean;
  onActivate: () => void;
  onClose: () => void;
  onPointerDown: (event: PointerEvent<HTMLDivElement>) => void;
}): ReactElement {
  const nameRef = useRef<HTMLSpanElement>(null);
  const clipped = useOverflowing(nameRef, name);

  return (
    <Tooltip disabled={dragging}>
      <TooltipTrigger
        delay={TOOLTIP_DELAY_MS}
        id={domId}
        render={
          <div
            role="tab"
            data-tab
            data-active={active}
            data-narrow={narrow}
            aria-selected={active}
            aria-controls="app-content"
            tabIndex={focusStop ? 0 : -1}
            onClick={onActivate}
            onPointerDown={onPointerDown}
            onAuxClick={(event: MouseEvent<HTMLDivElement>) => {
              if (event.button === 1) {
                onClose();
              }
            }}
            style={
              dragOffset === null
                ? undefined
                : { transform: `translateX(${dragOffset}px)`, zIndex: 1 }
            }
            className={cn(
              "group relative flex h-[26px] w-auto max-w-48 min-w-14 shrink items-center rounded-md border border-transparent bg-clip-padding pr-6.5 pl-2.5 outline-none select-none",
              "focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
              active
                ? "bg-selected text-foreground"
                : "text-text-muted hover:bg-border/40 hover:text-foreground/80",
              dragOffset !== null && "cursor-grabbing",
              revealed && "ring-2 ring-ring ring-inset",
            )}
          />
        }
      >
        <span
          ref={nameRef}
          data-tab-title
          data-clipped={clipped}
          className="min-w-0 flex-1 overflow-hidden text-sm whitespace-nowrap"
        >
          {name}
        </span>
        <Button
          variant="ghost"
          size="icon-sm"
          data-tab-close
          tabIndex={-1}
          aria-label={closeLabel}
          onClick={(event) => {
            event.stopPropagation();
            onClose();
          }}
          className={cn(
            "absolute right-1 size-5",
            "hover:bg-border dark:hover:bg-border",
            !active && "invisible group-hover:visible group-focus-visible:visible",
          )}
        >
          <XIcon className="size-3" />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom" align="start">
        <div className="flex flex-col gap-0.5">
          <span>{name}</span>
          <span className="text-background/70">{hint}</span>
        </div>
      </TooltipContent>
    </Tooltip>
  );
}

type DragState = {
  stop: TabStop;
  pointerId: number;
  originX: number;
  index: number;
  widths: number[];
  gap: number;
};

function useNarrowTabs(
  stripRef: RefObject<HTMLDivElement | null>,
  fillerRef: RefObject<HTMLDivElement | null>,
  layoutKey: string,
): ReadonlySet<string> {
  const [narrow, setNarrow] = useState<ReadonlySet<string>>(NO_TABS);
  useEffect(() => {
    const strip = stripRef.current;
    const box = strip?.parentElement;
    const filler = fillerRef.current;
    if (strip === null || box === null || box === undefined || filler === null) {
      return;
    }
    const measure = (): void => {
      const tabs = [...strip.querySelectorAll<HTMLElement>("[data-tab]")];
      const first = tabs[0];
      if (first === undefined) {
        setNarrow(NO_TABS);
        return;
      }
      const tabStyle = getComputedStyle(first);
      const geometry = {
        floor: px(tabStyle.minWidth),
        cap: px(tabStyle.maxWidth),
        gap: px(getComputedStyle(strip).columnGap),
        narrowBelow: NARROW_TAB_PX,
      };
      const room =
        box.getBoundingClientRect().width +
        filler.getBoundingClientRect().width -
        px(getComputedStyle(filler).minWidth);
      const asked = tabs.map((tab) => nameWidth(tab) + TAB_CHROME_PX);
      const answer = narrowTabs(asked, room, geometry);
      const next = new Set(tabs.flatMap((tab, index) => (answer[index] === true ? [tab.id] : [])));
      setNarrow((previous) => (sameMembers(previous, next) ? previous : next));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    observer.observe(filler);
    for (const tab of strip.querySelectorAll("[data-tab]")) {
      observer.observe(tab);
    }
    return () => observer.disconnect();
  }, [stripRef, fillerRef, layoutKey]);
  return narrow;
}

const NO_TABS: ReadonlySet<string> = new Set();

function nameWidth(tab: HTMLElement): number {
  const title = tab.querySelector("[data-tab-title]");
  if (title === null) {
    return 0;
  }
  const text = document.createRange();
  text.selectNodeContents(title);
  return text.getBoundingClientRect().width;
}

function sameMembers(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  return a.size === b.size && [...a].every((id) => b.has(id));
}

export function TabBar(): ReactElement {
  useReviewStore(useShallow((state) => Object.keys(state.sessions)));
  const tabs = useReviewStore((state) => state.tabs);
  const activeSessionId = useReviewStore((state) => state.activeSessionId);
  const activeStartTabId = useReviewStore((state) => state.activeStartTabId);
  const activateSession = useReviewStore((state) => state.activateSession);
  const activateStartTab = useReviewStore((state) => state.activateStartTab);
  const closeSession = useReviewStore((state) => state.closeSession);
  const reorderTabs = useReviewStore((state) => state.reorderTabs);
  const openStartTab = useReviewStore((state) => state.openStartTab);
  const closeStartTab = useReviewStore((state) => state.closeStartTab);
  const revealedId = useRevealedTab();
  const sessions = useReviewStore.getState().sessions;

  const slices = tabs.flatMap((stop) => (stop.kind === "session" ? (sessions[stop.id] ?? []) : []));
  const names = new Map(
    tabNames(slices.map((slice) => tabSubject(slice))).map((name, index) => [
      slices[index]?.id ?? "",
      name,
    ]),
  );
  const current = activeTabStop({ activeStartTabId, activeSessionId });
  const activeIndex = current === null ? -1 : tabs.findIndex((stop) => sameTabStop(stop, current));
  const focusIndex = activeIndex === -1 ? 0 : activeIndex;

  const stripRef = useRef<HTMLDivElement>(null);
  const fillerRef = useRef<HTMLDivElement>(null);
  const layoutKey = tabs
    .map((stop) =>
      stop.kind === "start" ? tabDomId(stop) : `${tabDomId(stop)}:${names.get(stop.id) ?? ""}`,
    )
    .join("\n");
  const narrow = useNarrowTabs(stripRef, fillerRef, layoutKey);
  const [clipped, setClipped] = useState({ start: false, end: false });
  const dragRef = useRef<DragState | null>(null);
  const [drag, setDrag] = useState<{ stop: TabStop; offset: number } | null>(null);

  useEffect(() => {
    const strip = stripRef.current;
    if (strip === null) {
      return;
    }
    const measure = (): void => {
      const overflow = strip.scrollWidth - strip.clientWidth;
      setClipped({
        start: strip.scrollLeft > 1,
        end: overflow > 1 && strip.scrollLeft < overflow - 1,
      });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(strip);
    strip.addEventListener("scroll", measure, { passive: true });
    return () => {
      observer.disconnect();
      strip.removeEventListener("scroll", measure);
    };
  }, [tabs.length]);

  useScrollIntoViewById(
    current === null ? null : tabDomId(current),
    { block: "nearest", inline: "nearest", when: clippedInStrip },
    [activeSessionId, activeStartTabId],
  );

  const activate = (stop: TabStop): void => {
    if (stop.kind === "start") {
      activateStartTab(stop.id);
    } else {
      activateSession(stop.id);
    }
    document.getElementById(tabDomId(stop))?.focus();
  };

  const activateAt = (index: number): void => {
    const target = tabs[index];
    if (target !== undefined) {
      activate(target);
    }
  };

  const moveFocused = (delta: number): void => {
    const target = clamp(focusIndex + delta, 0, tabs.length - 1);
    if (target === focusIndex) {
      return;
    }
    const stop = tabs[focusIndex];
    if (stop === undefined) {
      return;
    }
    reorderTabs(moved(tabs, focusIndex, target));
    document.getElementById(tabDomId(stop))?.focus();
  };

  const closeFromPointer = (stop: TabStop): void => {
    if (stop.kind === "start") {
      closeStartTab(stop.id);
    } else {
      closeSession(stop.id);
    }
    const state = useReviewStore.getState();
    const next = activeTabStop(state);
    if (next !== null) {
      document.getElementById(tabDomId(next))?.focus();
    }
  };

  const onTabPointerDown = (event: PointerEvent<HTMLDivElement>, stop: TabStop): void => {
    if (event.button !== 0 || (event.target as HTMLElement).closest("[data-tab-close]") !== null) {
      return;
    }
    if (stop.kind === "start") {
      activateStartTab(stop.id);
    } else {
      activateSession(stop.id);
    }

    const strip = stripRef.current;
    const elements = strip === null ? [] : [...strip.querySelectorAll<HTMLElement>("[data-tab]")];
    const index = elements.findIndex((tab) => tab.id === tabDomId(stop));
    if (index === -1 || elements.length < 2) {
      return;
    }
    const rects = elements.map((tab) => tab.getBoundingClientRect());
    const first = rects[0];
    const second = rects[1];
    const gap = first !== undefined && second !== undefined ? second.left - first.right : -1;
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

  const onTabPointerMove = (event: PointerEvent<HTMLDivElement>): void => {
    const state = dragRef.current;
    if (state === null || event.pointerId !== state.pointerId) {
      return;
    }
    const offset = event.clientX - state.originX;
    if (drag === null && Math.abs(offset) < DRAG_THRESHOLD_PX) {
      return;
    }
    let index = state.index;
    let widths = state.widths;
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
        break;
      }
    }
    if (index !== state.index) {
      const stops = useReviewStore.getState().tabs;
      reorderTabs(moved(stops, state.index, clamp(index, 0, stops.length - 1)));
      state.originX = event.clientX - travelled;
      state.index = index;
      state.widths = widths;
    }
    setDrag({ stop: state.stop, offset: event.clientX - state.originX });
  };

  const onTabPointerUp = (event: PointerEvent<HTMLDivElement>): void => {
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

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    const moveChord = event.altKey && event.shiftKey && !event.metaKey && !event.ctrlKey;
    switch (event.key) {
      case "ArrowLeft":
        event.preventDefault();
        if (moveChord) {
          moveFocused(-1);
        } else {
          activateAt(Math.max(focusIndex - 1, 0));
        }
        break;
      case "ArrowRight":
        event.preventDefault();
        if (moveChord) {
          moveFocused(1);
        } else {
          activateAt(Math.min(focusIndex + 1, tabs.length - 1));
        }
        break;
      case "Home":
        event.preventDefault();
        activateAt(0);
        break;
      case "End":
        event.preventDefault();
        activateAt(tabs.length - 1);
        break;
      default:
        break;
    }
  };

  return (
    <div className="flex min-w-0 flex-1 items-center gap-1">
      <div className="app-region-no-drag relative flex min-w-0 items-center">
        <div
          ref={stripRef}
          role="tablist"
          aria-label="Open reviews"
          onKeyDown={onKeyDown}
          onPointerMove={onTabPointerMove}
          onPointerUp={onTabPointerUp}
          onPointerCancel={onTabPointerUp}
          className="no-scrollbar flex min-w-0 items-center gap-1 overflow-x-auto"
        >
          {tabs.map((stop, index) => {
            const slice = stop.kind === "session" ? sessions[stop.id] : undefined;
            if (stop.kind === "session" && slice === undefined) {
              return null;
            }
            const name = slice === undefined ? "Start" : (names.get(slice.id) ?? slice.repo.name);
            return (
              <TabShell
                key={`${stop.kind}-${stop.id}`}
                domId={tabDomId(stop)}
                name={name}
                hint={
                  slice === undefined
                    ? "Ask for a review, or reopen one"
                    : tabHint(tabSubject(slice))
                }
                active={current !== null && sameTabStop(stop, current)}
                focusStop={index === focusIndex}
                closeLabel={`Close ${name}`}
                dragOffset={drag !== null && sameTabStop(drag.stop, stop) ? drag.offset : null}
                dragging={drag !== null}
                revealed={slice !== undefined && slice.id === revealedId}
                narrow={
                  narrow.has(tabDomId(stop)) && !(current !== null && sameTabStop(stop, current))
                }
                onActivate={() => activate(stop)}
                onClose={() => closeFromPointer(stop)}
                onPointerDown={(event) => onTabPointerDown(event, stop)}
              />
            );
          })}
        </div>
        {clipped.start && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-y-0 left-0 w-6 bg-linear-to-r from-sidebar to-transparent"
          />
        )}
        {clipped.end && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-y-0 right-0 w-6 bg-linear-to-l from-sidebar to-transparent"
          />
        )}
      </div>
      <TooltipHint side="bottom" align="start" content={<ShortcutHint id="tab.new" />}>
        <Button
          variant="chrome"
          size="icon"
          aria-label="New tab"
          className="app-region-no-drag shrink-0"
          onClick={openStartTab}
        >
          <PlusIcon />
        </Button>
      </TooltipHint>
      <div ref={fillerRef} className="ml-2 min-w-6 flex-1" />
    </div>
  );
}
