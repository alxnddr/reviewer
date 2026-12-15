import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactElement,
} from "react";
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { useVirtualizer } from "@tanstack/react-virtual";
import { Search } from "lucide-react";
import type { RecentReview } from "../../../shared/review-ipc";
import { countLabel } from "../../../shared/plural";
import { ARCHIVABLE, ArchiveButton, ArchiveUndo } from "@/components/Archive";
import { RecentReviewLines } from "@/components/RecentReviewLines";
import { useArchiveReview } from "@/components/ReviewHistory";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Kbd } from "@/components/ui/kbd";
import { cn } from "@/lib/utils";
import { shortcut, shortcutLabel, type ShortcutId } from "@/lib/shortcuts";
import { useCoarseNow } from "@/lib/use-coarse-now";
import { useArchiveUndoStore } from "@/stores/archive-undo";
import { useRecentReviewsStore, visibleRecents } from "@/stores/recent-reviews";
import { useReviewStore } from "@/stores/review";

const ROW_PX = 56;

const OVERSCAN = 6;

const PAGE_ROWS = 8;

const FOOTER_KEYS = [
  "recents.step",
  "recents.openReview",
  "recents.close",
] as const satisfies readonly ShortcutId[];

export function RecentReviews(): ReactElement {
  const open = useRecentReviewsStore((state) => state.open);
  const close = useRecentReviewsStore((state) => state.close);

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) {
          close();
        }
      }}
    >
      <DialogContent
        variant="glass"
        showCloseButton={false}
        className="top-[10vh] w-[min(46rem,calc(100%-4rem))]"
      >
        <RecentReviewsPanel />
      </DialogContent>
    </Dialog>
  );
}

function RecentReviewsPanel(): ReactElement {
  const phase = useRecentReviewsStore((state) => state.phase);
  const dir = useRecentReviewsStore((state) => state.dir);
  const unreadable = useRecentReviewsStore((state) => state.unreadable);
  const query = useRecentReviewsStore((state) => state.query);
  const activeIndex = useRecentReviewsStore((state) => state.activeIndex);
  const setQuery = useRecentReviewsStore((state) => state.setQuery);
  const setCursor = useRecentReviewsStore((state) => state.setCursor);
  const { reviews, total } = useVisibleRecents(query);
  const archive = useArchiveReview();
  const listId = useId();
  const titleId = useId();
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const now = useCoarseNow();
  const hoverRow = usePointerHover(setCursor);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const rowDomId = useCallback((index: number) => `${listId}-row-${index}`, [listId]);

  const virtualizer = useVirtualizer({
    count: reviews.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_PX,
    overscan: OVERSCAN,
  });

  useEffect(() => {
    if (activeIndex >= 0) {
      virtualizer.scrollToIndex(activeIndex, { align: "auto" });
    }
  }, [activeIndex, virtualizer]);

  const { openAt, onKeyDown } = useRecentsKeys(reviews, activeIndex);

  return (
    <>
      <DialogPrimitive.Title id={titleId} className="sr-only">
        Recent reviews
      </DialogPrimitive.Title>
      <header className="flex items-center gap-2.5 border-b border-foreground/10 px-4">
        <Search aria-hidden="true" className="size-4 shrink-0 text-text-faint" />
        <input
          ref={inputRef}
          type="text"
          role="combobox"
          aria-expanded
          aria-controls={listId}
          aria-labelledby={titleId}
          aria-activedescendant={activeIndex >= 0 ? rowDomId(activeIndex) : undefined}
          aria-autocomplete="list"
          autoComplete="off"
          spellCheck={false}
          placeholder="Search your reviews"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={onKeyDown}
          className="h-13 min-w-0 flex-1 bg-transparent text-base text-foreground outline-none placeholder:text-text-faint"
        />
        {phase === "loaded" && <RecentsCount shown={reviews.length} total={total} />}
      </header>

      {phase !== "loaded" && <div className="min-h-40 flex-1" />}
      {phase === "loaded" && reviews.length === 0 && (
        <EmptyRecents query={query} total={total} dir={dir} unreadable={unreadable} />
      )}
      {phase === "loaded" && reviews.length > 0 && (
        <div
          ref={scrollRef}
          id={listId}
          role="listbox"
          aria-labelledby={titleId}
          className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-1.5"
        >
          <div
            role="presentation"
            className="relative w-full"
            style={{ height: `${virtualizer.getTotalSize()}px` }}
          >
            {virtualizer.getVirtualItems().map((item) => (
              <RecentRowAt
                key={reviews[item.index]?.path ?? item.index}
                review={reviews[item.index]}
                id={rowDomId(item.index)}
                now={now}
                active={item.index === activeIndex}
                offset={item.start}
                onHover={(event) => hoverRow(item.index, event)}
                onOpen={() => openAt(item.index)}
                onArchive={archive}
              />
            ))}
          </div>
        </div>
      )}

      <RecentsFooter />
    </>
  );
}

function EmptyRecents({
  query,
  total,
  dir,
  unreadable,
}: {
  query: string;
  total: number;
  dir: string | null;
  unreadable: boolean;
}): ReactElement {
  const filtered = total > 0;
  return (
    <div className="flex min-h-40 flex-1 flex-col items-center justify-center gap-1.5 px-8 py-10 text-center">
      <p className="text-sm text-foreground">{emptyTitle(filtered, unreadable)}</p>
      <p className="max-w-sm text-xs leading-relaxed text-text-muted">
        <EmptyDetail filtered={filtered} unreadable={unreadable} query={query} dir={dir} />
      </p>
    </div>
  );
}

type RecentRowProps = {
  id: string;
  review: RecentReview;
  now: Date;
  active: boolean;
  offset: number;
  onHover: (event: ReactMouseEvent<HTMLDivElement>) => void;
  onOpen: () => void;
  onArchive: () => void;
};

function RecentRow({
  id,
  review,
  now,
  active,
  offset,
  onHover,
  onOpen,
  onArchive,
}: RecentRowProps): ReactElement {
  return (
    <div
      id={id}
      role="option"
      aria-selected={active}
      onMouseMove={onHover}
      onClick={onOpen}
      style={{
        position: "absolute",
        top: 0,
        left: 0,
        height: `${ROW_PX}px`,
        transform: `translateY(${offset}px)`,
      }}
      className={cn(
        "flex w-full cursor-pointer flex-col justify-center gap-0.5 rounded-lg px-2.5",
        ARCHIVABLE,
        active && "bg-foreground/8 dark:bg-foreground/10",
      )}
    >
      <RecentReviewLines review={review} now={now} archivable />
      <ArchiveButton onArchive={onArchive} focusable={false} className="absolute top-2 right-1.5" />
    </div>
  );
}

type EmptyDetailProps = {
  filtered: boolean;
  unreadable: boolean;
  query: string;
  dir: string | null;
};

function emptyTitle(filtered: boolean, unreadable: boolean): string {
  if (filtered) {
    return "No review matches that";
  }
  return unreadable ? "That folder would not open" : "No reviews yet";
}

function EmptyDetail({ filtered, unreadable, query, dir }: EmptyDetailProps): ReactElement {
  if (filtered) {
    return (
      <>
        Nothing in your reviews matches <span className="font-mono">{query.trim()}</span>.
      </>
    );
  }
  if (unreadable) {
    return (
      <>
        <span className="font-mono">{dir}</span> exists but could not be read — check its
        permissions.
      </>
    );
  }
  return (
    <>
      Reviews your agent publishes with <span className="font-mono">rvw</span> land in{" "}
      <span className="font-mono">{dir}</span> and show up here.
    </>
  );
}

function keyStep(key: string, count: number): number | null {
  switch (key) {
    case "ArrowDown":
      return 1;
    case "ArrowUp":
      return -1;
    case "PageDown":
      return PAGE_ROWS;
    case "PageUp":
      return -PAGE_ROWS;
    case "Home":
      return -count;
    case "End":
      return count;
    default:
      return null;
  }
}

type RowHover = (index: number, event: ReactMouseEvent<HTMLDivElement>) => void;

function usePointerHover(setCursor: (index: number) => void): RowHover {
  const pointerRef = useRef<{ x: number; y: number } | null>(null);
  // Chromium re-dispatches mousemove when content appears under a still pointer; take the cursor only on real movement.
  return useCallback(
    (index, event) => {
      const last = pointerRef.current;
      pointerRef.current = { x: event.clientX, y: event.clientY };
      if (last === null || (last.x === event.clientX && last.y === event.clientY)) {
        return;
      }
      setCursor(index);
    },
    [setCursor],
  );
}

function RecentsFooter(): ReactElement {
  const dir = useRecentReviewsStore((state) => state.dir);
  const truncated = useRecentReviewsStore((state) => state.truncated);
  const undoOffered = useArchiveUndoStore((state) => state.offer !== null);
  return (
    <footer className="flex items-center justify-between gap-4 border-t border-foreground/10 px-4 py-2 text-xs text-text-faint">
      {undoOffered ? (
        <span className="flex min-w-0 text-text-muted">
          <ArchiveUndo placement="inline" />
        </span>
      ) : (
        <span className="flex min-w-0 gap-x-3">
          <span className="min-w-0 truncate font-mono" title={dir ?? undefined}>
            {dir ?? ""}
          </span>
          {truncated > 0 && <span className="shrink-0">{truncated} older not shown</span>}
        </span>
      )}
      <span className="flex shrink-0 items-center gap-3">
        {FOOTER_KEYS.map((id) => (
          <span key={id} className="flex items-center gap-1">
            {shortcut(id).keys.map((key) => (
              <Kbd key={key}>{key}</Kbd>
            ))}
            {shortcutLabel(id)}
          </span>
        ))}
      </span>
    </footer>
  );
}

function RecentsCount({ shown, total }: { shown: number; total: number }): ReactElement | null {
  if (total <= 0) {
    return null;
  }
  return (
    <span className="shrink-0 text-xs tabular-nums text-text-faint">
      {shown === total ? countLabel(total, "review") : `${shown} of ${total}`}
    </span>
  );
}

type RecentRowAtProps = Omit<RecentRowProps, "review" | "onArchive"> & {
  review: RecentReview | undefined;
  onArchive: (review: RecentReview) => void;
};

function RecentRowAt({ review, onArchive, ...row }: RecentRowAtProps): ReactElement | null {
  if (review === undefined) {
    return null;
  }
  return <RecentRow {...row} review={review} onArchive={() => onArchive(review)} />;
}

type VisibleRecents = { reviews: readonly RecentReview[]; total: number };

type RecentsKeys = {
  openAt: (index: number) => void;
  onKeyDown: (event: ReactKeyboardEvent<HTMLInputElement>) => void;
};

function useVisibleRecents(query: string): VisibleRecents {
  const allReviews = useRecentReviewsStore((state) => state.reviews);
  const reviews = useMemo(
    () => visibleRecents({ reviews: allReviews, query }),
    [allReviews, query],
  );
  const total = useMemo(
    () => allReviews.filter((review) => review.archivedAt === undefined).length,
    [allReviews],
  );
  return { reviews, total };
}

function useRecentsKeys(reviews: readonly RecentReview[], activeIndex: number): RecentsKeys {
  const moveCursor = useRecentReviewsStore((state) => state.moveCursor);
  const close = useRecentReviewsStore((state) => state.close);
  const openReviewByPath = useReviewStore((state) => state.openReviewByPath);
  const openAt = useCallback(
    (index: number): void => {
      const review = reviews[index];
      if (review === undefined) {
        return;
      }
      // Close first: an open failure reports on the banner behind this panel.
      close();
      void openReviewByPath(review.path);
    },
    [reviews, close, openReviewByPath],
  );
  const onKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLInputElement>): void => {
      const step = keyStep(event.key, reviews.length);
      if (step !== null) {
        event.preventDefault();
        moveCursor(step);
      } else if (event.key === "Enter") {
        event.preventDefault();
        openAt(activeIndex);
      }
    },
    [moveCursor, openAt, activeIndex, reviews.length],
  );
  return { openAt, onKeyDown };
}
