import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, type RefObject } from "react";
import type { CodeViewHandle } from "@pierre/diffs/react";
import type { DiffSlot } from "../../../../shared/diff/comment-annotations";
import type { CommentNavEntry } from "./comment-navigation";
import { assertNever } from "../../../../shared/assert";
import { capturesScroll } from "../../../../shared/layers";
import type { LivePosition } from "@/lib/history";
import {
  anchorAt,
  createScrollCapture,
  planScrollRestore,
  type DiffAnchor,
  type PendingScroll,
} from "@/lib/scroll";

// Everything that moves the diff surface, in one place, because the only thing that
// matters about these five effects is how they *rank* against each other. They can all
// want the viewport in the same commit — a focused comment also selects its file; an
// activation carries both a persisted position and a focused file — and each scroll the
// reader did not ask for is a lost place in a long diff. So exactly one wins, and the
// ranking is: focus beats file-jump beats the activation restore. `planScrollRestore`
// states that ranking for the mount, where all three can be true at once.
//
// Two mechanisms enforce it, and both are deliberate. Declaration order settles which
// effect claims a commit first (React runs them in the order they are written). And each
// guard is either a value-compare against a mount-seeded ref or a consumed request, never
// a fire-once flag: the mount is then inert everywhere except the restore, and a
// StrictMode remount — which replays the same values, and re-serves an already-consumed
// request as the same idempotent scroll — stays inert too, where a boolean would flip and
// scroll.
//
// The two guards are not interchangeable. A ref-compare answers "did this change while I
// was mounted", which is unanswerable about the commit that mounts you — and every way into
// the diff from the tour doc is exactly that commit, since the doc replaces the diff pane
// (App.tsx). So a scroll the reader *asked* for is a request the store holds
// (`pendingScroll`) and this hook consumes, whichever of the three it is.
//
// The file jump is the one served both ways, and the split is what the two guards are for.
// A file the reader picked arrives as a request (`fileFocus`), because that pick is
// routinely the mount. A file focus that changes for a reason the reader did not ask for —
// a reload whose fresh diff no longer carries the focused path, so the store moves it
// (`effects.ts`) — has no request and no reader to disappoint, and the ref-compare below
// still catches it. They meet at `lastJumpedPath`, which the request claims, so the two can
// never both scroll. The layer reset is a pure ref-compare for the same reason, and it too
// stands down for a request in the same commit: going back to a place in another chapter, or a
// finding that clears the solo hiding it, changes the layer *and* asks for a scroll, and the
// reset — declared last, so the last `scrollTo` and the one Pierre keeps — used to win.
//
// One thing here is not a scroll at all: the place reader (`registerPlaceReader`), through which
// the store asks this surface where it is at the moment of a move, so the history entry for the
// place being left carries an anchor read from the live pane (`DiffAnchor`) rather than a
// debounced capture that may be a frame stale.

export type DiffScrollOptions = {
  /** The session's persisted scroll position, applied once on mount. Read
   * only at activation: the view is keyed per session, so a mount IS an
   * activation, and later updates to it are this hook's own captures. */
  restoreScrollTop: number;
  selectedFilePath: string | null;
  /** The jump this surface still owes: a focused comment (via `n`/`p` or the sidebar list),
   * the line a prose reference's chip asked for, or the file the reader picked, or null when
   * there is none outstanding. Consumed, not watched — see above. */
  pendingScroll: PendingScroll | null;
  /** The soloed layer, or null for the full diff. Its *change* resets the diff to the top. */
  activeLayerId: string | null;
  /** Every comment resolved against the loaded diff, in reading order. Passed in rather
   * than derived here: the floating counter already memoizes exactly this list and the
   * focus lookup below is only a `find` over it, so deriving it again would buy nothing
   * but the same sort run twice a render. */
  entries: readonly CommentNavEntry[];
  /** Reports a debounced scroll position back to the owning session's slice. */
  onScrollTop: (scrollTop: number) => void;
  /** Reports that the pending jump has been served, clearing the request. Handed back what
   * it served, not a bare acknowledgement, so a newer request made in between survives. */
  onScrollServed: (pending: PendingScroll) => void;
  /** Lends the store a reader of where this surface is scrolled to, for the life of the mount;
   * answers the unregister. Bound to the session the surface was mounted for. */
  registerPlaceReader: (reader: () => LivePosition) => () => void;
};

export type DiffScroll = {
  /** Put a comment's host row under the reader's eye — also the floating counter's
   * re-centre, which is why it is handed back rather than kept private. */
  scrollToComment: (entry: CommentNavEntry) => void;
  /** For the surface's `onScroll`: records the reader's place, debounced. */
  onScroll: (scrollTop: number) => void;
};

export function useDiffScroll(
  handleRef: RefObject<CodeViewHandle<DiffSlot> | null>,
  {
    restoreScrollTop,
    selectedFilePath,
    pendingScroll,
    activeLayerId,
    entries,
    onScrollTop,
    onScrollServed,
    registerPlaceReader,
  }: DiffScrollOptions,
): DiffScroll {
  // The one scroll owner on activation. The empty deps make this a mount-once
  // snapshot of the persisted position — a mount IS an activation (the view is
  // keyed per session), and later changes to those props are this view's own
  // captures, not new activations. A recorded position wins over the restored file focus,
  // and an outstanding request over both, so only one scrollTo ever fires. Instant — a tab
  // switch is a keyboard/click action, never animated. Position restore stays correct
  // through virtualized measurement: CodeView re-anchors the settled scroll as item
  // heights resolve, so no second call is needed.
  // oxlint-disable react-hooks/exhaustive-deps -- the empty deps are the design stated above: a mount-once activation snapshot, not a subscription to the props it reads
  useLayoutEffect(() => {
    const handle = handleRef.current;
    if (handle === null) {
      return;
    }
    const restore = planScrollRestore(restoreScrollTop, selectedFilePath, pendingScroll);
    switch (restore.kind) {
      case "comment":
      case "file":
      case "line":
      case "anchor":
        // The request effect below owns all four — it runs in this same commit and clears
        // the request. Naming the arms here is what keeps the restore from *also* firing and
        // stranding the reader at the top of the target's file.
        return;
      case "position":
        handle.scrollTo({ type: "position", position: restore.position, behavior: "instant" });
        return;
      case "item":
        handle.scrollTo({
          type: "item",
          id: restore.filePath,
          align: "start",
          behavior: "instant",
        });
        return;
      case "none":
        return;
      default:
        return assertNever(restore);
    }
  }, []);
  // oxlint-enable react-hooks/exhaustive-deps

  // A focused file that moved without anyone asking: a reload whose fresh diff no longer
  // carries the old path re-points the focus (`effects.ts`), and the reader should be
  // looking at what they are now focused on. Gated on an actual change of the focused file
  // from the last one jumped to — seeded with the activation snapshot, so the mount (owned
  // by the restore above) is a no-op and the two never both fire. A value-compare, not a
  // fire-once flag: a StrictMode remount replays with the same value and stays inert, where
  // a boolean guard would flip and jump. The reader's own picks (tree click, j/k, a file row
  // in the doc) come through the request effect instead and claim this ref on their way, so
  // this never serves them twice.
  const lastJumpedPath = useRef(selectedFilePath);
  // The focus as of this render, for the request effect's `anchor` arm, which has to claim the
  // file jump with it without taking the focus as a dependency — a dependency would re-run the
  // effect, and re-serve the request, on a focus change made while it was still outstanding.
  const selectedFileRef = useRef(selectedFilePath);
  selectedFileRef.current = selectedFilePath;

  // Put a comment's host row under the reader's eye. A placed comment centres on its
  // own line; an outdated one has no line on this diff — it renders at the file
  // header — so its file is brought to the top instead. Pure viewport: it touches no
  // store state, which is what lets the stepper's counter re-run it as a re-centre
  // after the reader has scrolled off, without re-triggering the focus effect below.
  // The scroll target is the entry's host `path`, never `comment.file`: an anchor
  // authored before a rename names a path no item carries, and the item is keyed by the
  // file's current one — the same resolution that placed the annotation.
  const scrollToComment = useCallback(
    (entry: CommentNavEntry): void => {
      const handle = handleRef.current;
      if (handle === null) {
        return;
      }
      if (entry.status === "placed" && entry.line !== null) {
        handle.scrollTo({
          type: "line",
          id: entry.path,
          lineNumber: entry.line,
          side: entry.comment.side,
          align: "center",
          behavior: "instant",
        });
      } else {
        handle.scrollTo({
          type: "item",
          id: entry.path,
          align: "start",
          behavior: "instant",
        });
      }
    },
    [handleRef],
  );

  // Serve the reader's outstanding jump to a comment (a sidebar click or an `n`/`p`
  // step). Declared BEFORE the file-jump effect below and seeding `lastJumpedPath`:
  // `focusComment` sets the request and `selectedFilePath` in one store write, so both
  // land in the same commit — running first and claiming the jump makes the file-jump
  // effect a no-op, so exactly one precise scroll fires (line/centre, not file/start).
  //
  // A layout effect, like the restore it outranks: after paint the reader would see the
  // frame this is correcting. And a *request*, not a compare, which is the whole fix —
  // this fires whether the focus changed under a mounted surface or the click is what
  // mounted the surface (from the tour doc), and a plain remount with nothing outstanding
  // scrolls nothing, so a tab bounce keeps the ring without losing the reader's place.
  //
  // Consumed even when nothing hosts the comment (soloed out, unplaceable, discarded):
  // this only runs with the diff loaded, so an entry that is absent now is absent for
  // good, and leaving the request standing would fire it at whatever mounts next.
  useLayoutEffect(() => {
    if (pendingScroll === null) {
      return;
    }
    onScrollServed(pendingScroll);
    switch (pendingScroll.kind) {
      case "comment": {
        const entry = entries.find((candidate) => candidate.comment.id === pendingScroll.commentId);
        if (entry === undefined) {
          return;
        }
        // Claim the jump so the file-jump effect (next) doesn't also scroll to the file.
        // The host path, matching what `focusComment` put in `selectedFilePath`.
        lastJumpedPath.current = entry.path;
        scrollToComment(entry);
        return;
      }
      // A reference names its place outright: the store placed the span against this diff
      // before asking, so there is nothing to resolve here and no fallback arm — a
      // reference the diff drifted past never becomes a request at all. Centred and
      // instant like a comment's, and through the same `type: "line"` target, which is what
      // makes it land on the line in the split and unified layouts alike.
      // The plainest of the three, and the one the ref-compare effect below would also
      // make — same target, same alignment, so which of the two serves it is invisible.
      // What the request buys is the mount the compare cannot see: from the tour doc this
      // is the whole of the jump, and without it the restore took the commit and left the
      // reader wherever the session's recorded scroll was.
      case "file": {
        lastJumpedPath.current = pendingScroll.path;
        handleRef.current?.scrollTo({
          type: "item",
          id: pendingScroll.path,
          align: "start",
          behavior: "instant",
        });
        return;
      }
      case "line": {
        lastJumpedPath.current = pendingScroll.path;
        handleRef.current?.scrollTo({
          type: "line",
          id: pendingScroll.path,
          lineNumber: pendingScroll.line,
          side: pendingScroll.side,
          align: "center",
          behavior: "instant",
        });
        return;
      }
      // Back or Forward to a place on the diff. The anchor's file is the one that held the
      // viewport's top edge, which need not be the focused file — so it is the *focus* the
      // jump claims (the return restored it in this same write), or the file-jump effect would
      // follow it to the top of a file the reader was not looking at.
      case "anchor": {
        lastJumpedPath.current = selectedFileRef.current;
        const handle = handleRef.current;
        if (handle !== null) {
          scrollToAnchor(handle, pendingScroll, selectedFileRef.current);
        }
        return;
      }
      default:
        return assertNever(pendingScroll);
    }
  }, [pendingScroll, entries, scrollToComment, onScrollServed, handleRef]);

  useEffect(() => {
    if (selectedFilePath === lastJumpedPath.current) {
      return;
    }
    lastJumpedPath.current = selectedFilePath;
    if (selectedFilePath !== null) {
      // Instant: file jumps come from clicks and keyboard, never animated.
      handleRef.current?.scrollTo({
        type: "item",
        id: selectedFilePath,
        align: "start",
        behavior: "instant",
      });
    }
  }, [handleRef, selectedFilePath]);

  // Read at scroll time so a solo whose scroll fires inside the capture debounce
  // is gated by the state at the moment it scrolled, not at commit.
  const activeLayerIdRef = useRef(activeLayerId);
  activeLayerIdRef.current = activeLayerId;
  // Changing the active layer — soloing one, stepping to the next, or clearing back
  // to the full diff — resets the view to the top, so each layer (and the full diff
  // on deactivation) starts at its chapter-intro band instead of inheriting where
  // the last view was left. Seeded with the mount value and value-compared, so the
  // mount stays a no-op — that is the persisted-position restore's job,
  // and a StrictMode replay with the same value stays inert where a fire-once flag
  // would clobber a real position. Instant — layer changes are keyboard/click, never
  // animated. While a layer is active this reset is not captured (capturesScroll is
  // false), so it never rewrites the full diff's persisted scroll; the deactivation
  // reset lands on the full diff and is the session's own to persist.
  //
  // Except under a request in the same commit (see the header): the reader asked for a place in
  // the layer they are arriving in, and the top of it is not that place. The request effect
  // above has already scrolled; a non-null `pendingScroll` here is this commit's, because a
  // mounted surface consumes every request in the commit it arrives in.
  const lastLayerId = useRef(activeLayerId);
  useLayoutEffect(() => {
    if (activeLayerId === lastLayerId.current) {
      return;
    }
    lastLayerId.current = activeLayerId;
    if (pendingScroll !== null) {
      return;
    }
    handleRef.current?.scrollTo({ type: "position", position: 0, behavior: "instant" });
  }, [handleRef, activeLayerId, pendingScroll]);

  // The store's window onto this pane, for the life of the mount. Read only when a move asks —
  // a handful of rendered items' tops, once per click — so nothing is computed per scroll.
  useEffect(
    () =>
      registerPlaceReader(() => ({
        surface: "diff",
        anchor: handleRef.current === null ? null : readAnchor(handleRef.current),
      })),
    [registerPlaceReader, handleRef],
  );

  // Capture rides CodeView's public onScroll (internally subscribeToScroll) — no
  // DOM polling. Debounced so a fast scroll is not a write per frame, and flushed
  // on unmount so the last position before a tab switch survives.
  const capture = useMemo(() => createScrollCapture(onScrollTop), [onScrollTop]);
  useEffect(() => () => capture.flush(), [capture]);

  const onScroll = useCallback(
    (scrollTop: number): void => {
      // A soloed layer's scroll is derived view state — never the reader's place
      // in the full diff, so it must not be captured or persisted.
      if (capturesScroll(activeLayerIdRef.current)) {
        capture.notify(scrollTop);
      }
    },
    [capture],
  );

  return { scrollToComment, onScroll };
}

/** Where the pane stands now, off CodeView's public reads: the logical scroll top and the tops of
 * the items it has rendered, handed to the pure capture (`anchorAt`). Null before the instance
 * exists or has laid anything out. DOM-backed, so untested here; the decision is `anchorAt`'s. */
function readAnchor(handle: CodeViewHandle<DiffSlot>): DiffAnchor | null {
  const instance = handle.getInstance();
  if (instance === undefined) {
    return null;
  }
  const items: { id: string; top: number }[] = [];
  for (const item of instance.getRenderedItems()) {
    const top = instance.getTopForItem(item.id);
    if (top !== undefined) {
      items.push({ id: item.id, top });
    }
  }
  return anchorAt(instance.getScrollTop(), items);
}

/** Put the pane back where an anchor says it was: the anchored item's top, plus the offset into
 * it. Pierre's item target resolves to `top − offset`, hence the sign. An item the surface no
 * longer carries — the file left the diff, or the chapter no longer covers it — falls back to the
 * focused file's top, and with neither to the top of the pane, which is where a layer change
 * would have put it. */
function scrollToAnchor(
  handle: CodeViewHandle<DiffSlot>,
  anchor: DiffAnchor,
  focusedPath: string | null,
): void {
  if (handle.getItem(anchor.path) !== undefined) {
    handle.scrollTo({
      type: "item",
      id: anchor.path,
      align: "start",
      offset: -anchor.offset,
      behavior: "instant",
    });
  } else if (focusedPath !== null && handle.getItem(focusedPath) !== undefined) {
    handle.scrollTo({ type: "item", id: focusedPath, align: "start", behavior: "instant" });
  } else {
    handle.scrollTo({ type: "position", position: 0, behavior: "instant" });
  }
}
