import { useEffect, useState, type ReactElement, type ReactNode } from "react";
import { Archive, ChevronDown, ChevronRight } from "lucide-react";
import { TooltipHint } from "@/components/ui/tooltip";
import { POPOVER_SURFACE } from "@/components/ui/surface";
import { cn } from "@/lib/utils";
import { UNDO_MS, useArchiveUndoStore } from "@/stores/archive-undo";

// Archiving on the start screen and in the reviews picker (`shared/archive.ts` says what it is):
// the hover action a row carries, the Undo offered after it, and the Archived entry at a column's
// foot that lists what was put away, each with Unarchive.

/** A row that carries the archive action is this group; what the action covers while it shows
 * takes `UNDER_ARCHIVE`. */
export const ARCHIVABLE = "group/archivable";

/** Hidden while the archive action shows over it: on hover, and while the action has focus. */
export const UNDER_ARCHIVE =
  "group-hover/archivable:opacity-0 group-has-[[data-archive]:focus-visible]/archivable:opacity-0";

type ArchiveButtonProps = {
  onArchive: () => void;
  className?: string;
  /** False where focus stays elsewhere by design (the picker keeps it in its field). */
  focusable?: boolean;
};

/** The row's archive action: a quiet icon shown on hover and on focus, laid over the row's age by
 * the caller (`className`) so nothing moves when it appears. */
export function ArchiveButton({
  onArchive,
  className,
  focusable = true,
}: ArchiveButtonProps): ReactElement {
  return (
    <TooltipHint content="Archive" side="top" align="end">
      <button
        type="button"
        data-archive
        aria-label="Archive"
        tabIndex={focusable ? undefined : -1}
        // Not focusable: a press must not take focus out of the field that holds it either.
        onMouseDown={focusable ? undefined : (event) => event.preventDefault()}
        onClick={(event) => {
          // Inside a row that opens on click: archiving must not also open it.
          event.stopPropagation();
          onArchive();
        }}
        className={cn(
          "grid size-6 place-items-center rounded-md text-text-faint opacity-0 outline-none group-hover/archivable:opacity-100 hover:bg-foreground/8 hover:text-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring",
          className,
        )}
      >
        <Archive aria-hidden="true" className="size-[15px]" />
      </button>
    </TooltipHint>
  );
}

/** The Undo for the latest archive, for `UNDO_MS`: a bar floating at the foot of the start screen,
 * or a line in the picker's footer. Nothing while there is no offer. */
export function ArchiveUndo({
  placement,
}: {
  placement: "floating" | "inline";
}): ReactElement | null {
  const offer = useArchiveUndoStore((state) => state.offer);
  const dismiss = useArchiveUndoStore((state) => state.dismiss);
  useEffect(() => {
    if (offer === null) {
      return;
    }
    const timer = setTimeout(() => dismiss(offer.id), UNDO_MS);
    return () => clearTimeout(timer);
  }, [offer, dismiss]);
  if (offer === null) {
    return null;
  }
  return (
    <div
      role="status"
      className={cn(
        "flex min-w-0 items-center gap-3",
        placement === "floating" &&
          cn(
            POPOVER_SURFACE,
            "absolute bottom-4 left-1/2 z-20 max-w-[min(30rem,calc(100%-2rem))] -translate-x-1/2 py-1.5 pr-1.5 pl-3 text-sm",
          ),
      )}
    >
      <span className="min-w-0 truncate">Archived “{offer.title}”</span>
      <button
        type="button"
        onClick={() => {
          offer.undo();
          dismiss(offer.id);
        }}
        className="shrink-0 rounded-md px-2 py-0.5 font-medium text-foreground outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
      >
        Undo
      </button>
    </div>
  );
}

/** A column's Archived entry: the count, opening the archived rows beneath it. Nothing when none
 * is archived. */
export function ArchivedEntry({
  count,
  className,
  children,
}: {
  count: number;
  className?: string;
  children: ReactNode;
}): ReactElement | null {
  const [open, setOpen] = useState(false);
  if (count === 0) {
    return null;
  }
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <div className={className}>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="inline-flex items-center gap-1 rounded-sm text-xs text-text-faint outline-none hover:text-text-muted focus-visible:ring-2 focus-visible:ring-ring"
      >
        <Chevron aria-hidden="true" className="size-3.5" />
        Archived
        <span className="tabular-nums">{count}</span>
      </button>
      {open && <div className="mt-1 flex flex-col">{children}</div>}
    </div>
  );
}

/** The action on an archived row. */
export function UnarchiveButton({
  onUnarchive,
  className,
}: {
  onUnarchive: () => void;
  className?: string;
}): ReactElement {
  return (
    <button
      type="button"
      onClick={onUnarchive}
      className={cn(
        "shrink-0 rounded-md px-1.5 py-0.5 text-xs text-muted-foreground outline-none hover:bg-foreground/8 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring",
        className,
      )}
    >
      Unarchive
    </button>
  );
}
