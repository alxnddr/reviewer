import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactElement,
  type RefObject,
} from "react";
import { PlusIcon } from "lucide-react";
import { useShallow } from "zustand/react/shallow";
import { TabShell } from "@/components/TabShell";
import { Button } from "@/components/ui/button";
import { TooltipHint } from "@/components/ui/tooltip";
import { ShortcutHint } from "@/components/ui/kbd";
import { tabHint, tabNames, type TabSubject } from "@/lib/tab-name";
import { useNarrowTabs } from "@/lib/use-narrow-tabs";
import { useScrollIntoViewById } from "@/lib/use-scroll-into-view";
import { moved, useTabDrag } from "@/lib/use-tab-drag";
import { clamp } from "../../../shared/clamp";
import type { SessionId } from "../../../shared/session";
import {
  activeTabStop,
  sameTabStop,
  useReviewStore,
  type ReviewState,
  type SessionSlice,
  type TabStop,
} from "@/stores/review";

type StripClipped = { start: boolean; end: boolean };

type TabActions = { select: (stop: TabStop) => void; close: (stop: TabStop) => void };

const REVEAL_MS = 1200;

function tabDomId(stop: TabStop): string {
  return `${stop.kind}-tab-${stop.id}`;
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

function tabSlices(state: ReviewState): SessionSlice[] {
  return state.tabs.flatMap((stop) =>
    stop.kind === "session" ? (state.sessions[stop.id] ?? []) : [],
  );
}

function tabNamesById(state: ReviewState): Record<string, string> {
  const slices = tabSlices(state);
  const names = tabNames(slices.map((slice) => tabSubject(slice)));
  return Object.fromEntries(
    slices.map((slice, index) => [slice.id, names[index] ?? slice.repo.name]),
  );
}

function tabHintsById(state: ReviewState): Record<string, string> {
  return Object.fromEntries(
    tabSlices(state).map((slice) => [slice.id, tabHint(tabSubject(slice))]),
  );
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

function focusTab(stop: TabStop): void {
  document.getElementById(tabDomId(stop))?.focus();
}

function useRevealedTab(): SessionId | null {
  const revealed = useReviewStore((state) => state.revealedSession);
  const [shown, setShown] = useState<{ id: SessionId; nonce: number } | null>(null);
  const seen = useRef(revealed?.nonce ?? null);

  // Two effects: under StrictMode a timer started in the ref-guarded effect would be cleared and never restarted.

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

function useStripClipped(stripRef: RefObject<HTMLDivElement | null>, count: number): StripClipped {
  const [clipped, setClipped] = useState<StripClipped>({ start: false, end: false });
  useEffect(() => {
    const strip = stripRef.current;
    if (strip === null) {
      return;
    }
    const measure = (): void => {
      const overflow = strip.scrollWidth - strip.clientWidth;
      // 1px slack: sub-pixel strip widths flicker at the ends.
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
  }, [stripRef, count]);
  return clipped;
}

function useTabActions(): TabActions {
  const activateSession = useReviewStore((state) => state.activateSession);
  const activateStartTab = useReviewStore((state) => state.activateStartTab);
  const closeSession = useReviewStore((state) => state.closeSession);
  const closeStartTab = useReviewStore((state) => state.closeStartTab);
  const select = (stop: TabStop): void => {
    if (stop.kind === "start") {
      activateStartTab(stop.id);
    } else {
      activateSession(stop.id);
    }
  };
  const close = (stop: TabStop): void => {
    if (stop.kind === "start") {
      closeStartTab(stop.id);
    } else {
      closeSession(stop.id);
    }
    const next = activeTabStop(useReviewStore.getState());
    if (next !== null) {
      focusTab(next);
    }
  };
  return { select, close };
}

function tabKeyHandler(
  tabs: TabStop[],
  focusIndex: number,
  activateAt: (index: number) => void,
  moveFocused: (delta: number) => void,
): (event: KeyboardEvent<HTMLDivElement>) => void {
  return (event) => {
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
}

export function TabBar(): ReactElement {
  const tabs = useReviewStore((state) => state.tabs);
  const names = useReviewStore(useShallow(tabNamesById));
  const hints = useReviewStore(useShallow(tabHintsById));
  const activeSessionId = useReviewStore((state) => state.activeSessionId);
  const activeStartTabId = useReviewStore((state) => state.activeStartTabId);
  const reorderTabs = useReviewStore((state) => state.reorderTabs);
  const openStartTab = useReviewStore((state) => state.openStartTab);
  const revealedId = useRevealedTab();
  const { select, close } = useTabActions();

  const current = activeTabStop({ activeStartTabId, activeSessionId });
  const activeIndex = current === null ? -1 : tabs.findIndex((stop) => sameTabStop(stop, current));
  const focusIndex = activeIndex === -1 ? 0 : activeIndex;

  const stripRef = useRef<HTMLDivElement>(null);
  const fillerRef = useRef<HTMLDivElement>(null);
  const layoutKey = tabs
    .map((stop) =>
      stop.kind === "start" ? tabDomId(stop) : `${tabDomId(stop)}:${names[stop.id] ?? ""}`,
    )
    .join("\n");
  const narrow = useNarrowTabs(stripRef, fillerRef, layoutKey);
  const clipped = useStripClipped(stripRef, tabs.length);
  const { drag, onPointerDown, onPointerMove, onPointerUp } = useTabDrag(stripRef, select);

  useScrollIntoViewById(
    current === null ? null : tabDomId(current),
    { block: "nearest", inline: "nearest", when: clippedInStrip },
    [activeSessionId, activeStartTabId],
  );

  const activate = (stop: TabStop): void => {
    select(stop);
    focusTab(stop);
  };

  const activateAt = (index: number): void => {
    const target = tabs[index];
    if (target !== undefined) {
      activate(target);
    }
  };

  const moveFocused = (delta: number): void => {
    const target = clamp(focusIndex + delta, 0, tabs.length - 1);
    const stop = tabs[focusIndex];
    if (target === focusIndex || stop === undefined) {
      return;
    }
    reorderTabs(moved(tabs, focusIndex, target));
    focusTab(stop);
  };

  const onKeyDown = tabKeyHandler(tabs, focusIndex, activateAt, moveFocused);

  return (
    <div className="flex min-w-0 flex-1 items-center gap-1">
      <div className="app-region-no-drag relative flex min-w-0 items-center">
        <div
          ref={stripRef}
          role="tablist"
          aria-label="Open reviews"
          onKeyDown={onKeyDown}
          // Move/up live on the strip: a reorder remounts the pressed tab mid-drag.
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
          className="no-scrollbar flex min-w-0 items-center gap-1 overflow-x-auto"
        >
          {tabs.map((stop, index) => {
            const sessionName = stop.kind === "session" ? names[stop.id] : undefined;
            if (stop.kind === "session" && sessionName === undefined) {
              return null;
            }
            const name = sessionName ?? "Start";
            const domId = tabDomId(stop);
            const active = current !== null && sameTabStop(stop, current);
            return (
              <TabShell
                key={`${stop.kind}-${stop.id}`}
                domId={domId}
                name={name}
                hint={
                  stop.kind === "start" ? "Ask for a review, or reopen one" : (hints[stop.id] ?? "")
                }
                active={active}
                focusStop={index === focusIndex}
                closeLabel={`Close ${name}`}
                dragOffset={drag !== null && sameTabStop(drag.stop, stop) ? drag.offset : null}
                dragging={drag !== null}
                revealed={stop.kind === "session" && stop.id === revealedId}
                narrow={narrow.has(domId) && !active}
                onActivate={() => activate(stop)}
                onClose={() => close(stop)}
                onPointerDown={(event) => onPointerDown(event, stop, domId)}
              />
            );
          })}
        </div>
        <StripFades clipped={clipped} />
      </div>
      <NewTabButton onClick={openStartTab} />
      <div ref={fillerRef} className="ml-2 min-w-6 flex-1" />
    </div>
  );
}

function StripFades({ clipped }: { clipped: StripClipped }): ReactElement {
  return (
    <>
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
    </>
  );
}

function NewTabButton({ onClick }: { onClick: () => void }): ReactElement {
  return (
    <TooltipHint side="bottom" align="start" content={<ShortcutHint id="tab.new" />}>
      <Button
        variant="chrome"
        size="icon"
        aria-label="New tab"
        className="app-region-no-drag shrink-0"
        onClick={onClick}
      >
        <PlusIcon />
      </Button>
    </TooltipHint>
  );
}
