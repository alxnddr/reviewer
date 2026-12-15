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
  const truncated = useRecentReviewsStore((state) => state.truncated);
  const unreadable = useRecentReviewsStore((state) => state.unreadable);
  const query = useRecentReviewsStore((state) => state.query);
  const allReviews = useRecentReviewsStore((state) => state.reviews);
  const activeIndex = useRecentReviewsStore((state) => state.activeIndex);
  const setQuery = useRecentReviewsStore((state) => state.setQuery);
  const moveCursor = useRecentReviewsStore((state) => state.moveCursor);
  const setCursor = useRecentReviewsStore((state) => state.setCursor);
  const close = useRecentReviewsStore((state) => state.close);
  const openReviewByPath = useReviewStore((state) => state.openReviewByPath);

  const reviews = useMemo(
    () => visibleRecents({ reviews: allReviews, query }),
    [allReviews, query],
  );
  const total = useMemo(
    () => allReviews.filter((review) => review.archivedAt === undefined).length,
    [allReviews],
  );
  const archive = useArchiveReview();
  const undoOffered = useArchiveUndoStore((state) => state.offer !== null);
  const listId = useId();
  const titleId = useId();
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const pointerRef = useRef<{ x: number; y: number } | null>(null);
  const now = useCoarseNow();

  const hoverRow = useCallback(
    (index: number, event: ReactMouseEvent<HTMLDivElement>): void => {
      const last = pointerRef.current;
      pointerRef.current = { x: event.clientX, y: event.clientY };
      if (last === null || (last.x === event.clientX && last.y === event.clientY)) {
        return;
      }
      setCursor(index);
    },
    [setCursor],
  );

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

  const openAt = useCallback(
    (index: number): void => {
      const review = reviews[index];
      if (review === undefined) {
        return;
      }
      close();
      void openReviewByPath(review.path);
    },
    [reviews, close, openReviewByPath],
  );

  const onKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLInputElement>): void => {
      switch (event.key) {
        case "ArrowDown":
          event.preventDefault();
          moveCursor(1);
          break;
        case "ArrowUp":
          event.preventDefault();
          moveCursor(-1);
          break;
        case "PageDown":
          event.preventDefault();
          moveCursor(PAGE_ROWS);
          break;
        case "PageUp":
          event.preventDefault();
          moveCursor(-PAGE_ROWS);
          break;
        case "Home":
          event.preventDefault();
          moveCursor(-reviews.length);
          break;
        case "End":
          event.preventDefault();
          moveCursor(reviews.length);
          break;
        case "Enter":
          event.preventDefault();
          openAt(activeIndex);
          break;
      }
    },
    [moveCursor, openAt, activeIndex, reviews.length],
  );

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
        {phase === "loaded" && total > 0 && (
          <span className="shrink-0 text-xs tabular-nums text-text-faint">
            {reviews.length === total
              ? countLabel(total, "review")
              : `${reviews.length} of ${total}`}
          </span>
        )}
      </header>

      {phase === "loaded" ? (
        reviews.length === 0 ? (
          <EmptyRecents query={query} total={total} dir={dir} unreadable={unreadable} />
        ) : (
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
              {virtualizer.getVirtualItems().map((item) => {
                const review = reviews[item.index];
                return review === undefined ? null : (
                  <RecentRow
                    key={review.path}
                    id={rowDomId(item.index)}
                    review={review}
                    now={now}
                    active={item.index === activeIndex}
                    offset={item.start}
                    onHover={(event) => hoverRow(item.index, event)}
                    onOpen={() => openAt(item.index)}
                    onArchive={() => archive(review)}
                  />
                );
              })}
            </div>
          </div>
        )
      ) : (
        <div className="min-h-40 flex-1" />
      )}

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
      <p className="text-sm text-foreground">
        {filtered
          ? "No review matches that"
          : unreadable
            ? "That folder would not open"
            : "No reviews yet"}
      </p>
      <p className="max-w-sm text-xs leading-relaxed text-text-muted">
        {filtered ? (
          <>
            Nothing in your reviews matches <span className="font-mono">{query.trim()}</span>.
          </>
        ) : unreadable ? (
          <>
            <span className="font-mono">{dir}</span> exists but could not be read — check its
            permissions.
          </>
        ) : (
          <>
            Reviews your agent publishes with <span className="font-mono">rvw</span> land in{" "}
            <span className="font-mono">{dir}</span> and show up here.
          </>
        )}
      </p>
    </div>
  );
}

function RecentRow({
  id,
  review,
  now,
  active,
  offset,
  onHover,
  onOpen,
  onArchive,
}: {
  id: string;
  review: RecentReview;
  now: Date;
  active: boolean;
  offset: number;
  onHover: (event: ReactMouseEvent<HTMLDivElement>) => void;
  onOpen: () => void;
  onArchive: () => void;
}): ReactElement {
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
