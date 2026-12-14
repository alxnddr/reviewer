import { createDebouncer } from "../../../shared/debounce";
import type { ReviewSide } from "../../../shared/review";

/** A scroll the reader asked for that the diff surface has not performed yet — the one
 * kind that survives the surface not being mounted, because the click that asks for it is
 * routinely the click that mounts it (all three of these are reachable from the Summary and
 * the Guide, which replace the diff pane). The store holds one at a time and the hook consumes it;
 * `slice.ts`'s `pendingScroll` is where the rest of that reasoning lives.
 *
 * One union rather than a field per kind: at most one of these can be outstanding, and two
 * nullable fields would let a served comment jump leave a line jump standing to fire at
 * whatever mounts next — the exact failure the request-not-a-flag design exists to prevent.
 *
 * `comment` names a finding and lets the hook resolve where it hosts (a placed one centres
 * on its line, a stranded one lands on its file header). `line` names the place directly,
 * already placed against the loaded diff by the action that asked — a prose reference has
 * no annotation to look up, so the store resolves it and asks for nothing when it drifted.
 * `file` is the coarsest and the one with the most call sites: every gesture that picks a
 * whole file — a rail row, a chapter's file row, a bare-path reference, j/k, ⇧R — lands the
 * file's header at the top, which is what picking a file has always meant here.
 *
 * `file` being in this union at all is the fix for a bug worth naming, because the shape
 * that had it looks reasonable: a file jump used to be *only* something the surface watched
 * for (`use-diff-scroll`'s `lastJumpedPath` compare), which cannot see the jump that mounts
 * the surface — so from the overview the rail moved onto the file and the diff pane stayed
 * exactly where the session's recorded scroll had left it. The reader was told they had
 * arrived and they had not.
 *
 * `anchor` is the fourth and the only one the reader never asks for by name: going back or
 * forward (`lib/history.ts`) to a place on the diff they left, which is a file and a pixel
 * offset into it (`DiffAnchor`) rather than a line or a finding. It is a request for the same
 * reason the other three are — going back from a document page mounts the surface it lands on. */
export type PendingScroll =
  | { kind: "comment"; commentId: string }
  | { kind: "file"; path: string }
  | ({ kind: "line" } & LineTarget)
  | ({ kind: "anchor" } & DiffAnchor);

/** Where the diff pane stood, as something that survives the pane being rebuilt: the file whose
 * item holds the top edge of the viewport, and how many pixels into that item the edge was.
 *
 * Not the raw `scrollTop`, which is what the session persists and what a tab bounce restores.
 * That number is exact only against the layout it was read from, and history crosses layouts —
 * a document page unmounts the pane, a chapter solo filters its files, and a remounted CodeView
 * starts every item above the viewport at an *estimated* height until it measures it. A pixel
 * total is wrong by the sum of those estimates; an offset into one named item is wrong by none
 * of them, because Pierre resolves an item target against the item's own top every frame until
 * it settles (`CodeView.resolveScrollTargetTop`), so the estimates above it stop mattering.
 *
 * `offset` is in the CodeView's logical scroll space — `scrollTop − getTopForItem(path)` — and
 * may be negative when the viewport's top is in the padding above the first item. Rounded to
 * whole pixels at capture, so two reads of an unmoved pane are the same anchor. */
export type DiffAnchor = { path: string; offset: number };

/** The capture half of `DiffAnchor`, as a value: given the pane's logical `scrollTop` and the
 * rendered items with their tops, in render order, the item whose top is the last at or above
 * the viewport's top edge. Before every item (the padding above the first), the first one, at a
 * negative offset; with nothing rendered — a pane that has not laid out — no anchor at all,
 * which the restore reads as "land on the focused file" rather than inventing a place.
 *
 * Rendered items rather than every item, because CodeView only knows tops it has laid out; the
 * window it renders always straddles the viewport, so the item holding the top edge is in it. */
export function anchorAt(
  scrollTop: number,
  items: readonly { id: string; top: number }[],
): DiffAnchor | null {
  let anchor = items[0];
  if (anchor === undefined) {
    return null;
  }
  for (const item of items) {
    if (item.top > scrollTop) {
      break;
    }
    anchor = item;
  }
  return { path: anchor.id, offset: Math.round(scrollTop - anchor.top) };
}

/** One line of one file, on one side: where a reference's chip lands. The line is the
 * *placed* one, not the authored `startLine` — the action that builds this resolves the
 * reference against the loaded diff first, so a target that exists is the only kind that
 * ever reaches the surface. */
export type LineTarget = { path: string; line: number; side: ReviewSide };

/** Whether two requests are the same one. The hook reports back what it served and the
 * store clears only that, so a jump the reader made in between is never dropped on the
 * floor; a value compare rather than identity, because the request travels store → props →
 * effect and nothing on that path promises to hand back the same object. */
export function samePendingScroll(a: PendingScroll, b: PendingScroll): boolean {
  switch (a.kind) {
    case "comment":
      return b.kind === "comment" && a.commentId === b.commentId;
    case "file":
      return b.kind === "file" && a.path === b.path;
    case "line":
      return b.kind === "line" && a.path === b.path && a.line === b.line && a.side === b.side;
    case "anchor":
      return b.kind === "anchor" && a.path === b.path && a.offset === b.offset;
  }
}

/** What a session activation asks of the diff surface. The single scroll owner:
 * exactly one of these drives the one `scrollTo` per mount, so a pending jump, a
 * persisted scroll position and a file-jump can never two-of-them fire. Absence is a
 * distinct arm — never `0`-as-maybe. */
export type ScrollRestore =
  | PendingScroll
  | { kind: "position"; position: number }
  | { kind: "item"; filePath: string }
  | { kind: "none" };

/** The mount half of `use-diff-scroll`'s ranking — focus beats file-jump beats the
 * activation restore — as a value, since a mount is where all three can be true at once.
 *
 * An outstanding request wins outright: that mount *is* the click (a document page unmounts
 * the diff pane, so opening a finding or a reference from it mounts the surface), and it is
 * what the reader asked for one frame ago. Then position: a recorded scroll is the exact
 * spot the reader left, so it outranks the `item` arm below — which is the file focus the
 * *session* carried in, a restored preference rather than a request.
 *
 * That last distinction is the whole reason a `file` request exists beside the `item` arm:
 * the two name the same scroll and rank on opposite sides of position, and reading them as
 * one is the bug where a chapter's file row moved the rail and left the diff where it was.
 * With no scroll but a focused file, jump to it; with neither, the view starts at the top.
 * A `scrollTop` of `0` is "top", which needs no position restore, so it falls through to
 * the file-jump / top arms — both indistinguishable from a pixel-`0` scroll, so nothing is
 * lost. */
export function planScrollRestore(
  scrollTop: number,
  selectedFilePath: string | null,
  pending: PendingScroll | null,
): ScrollRestore {
  if (pending !== null) {
    return pending;
  }
  if (scrollTop > 0) {
    return { kind: "position", position: scrollTop };
  }
  if (selectedFilePath !== null) {
    return { kind: "item", filePath: selectedFilePath };
  }
  return { kind: "none" };
}

/** The two pages of a review that are documents rather than the diff: the Summary it opens on
 * and the Guide, the author's prose. Named here, beside the scroll mechanism they share, so the
 * store's location and this module mean one thing by "a document page". */
export type DocPage = "summary" | "guide";

/** Where each document page was last scrolled to, as it reported it. One position per page: the
 * two are different documents, and a reader who reads the Summary, opens the Guide and comes
 * back expects each where they left it. */
export type DocTops = { readonly summary: number; readonly guide: number };

export const NO_DOC_TOPS: DocTops = { summary: 0, guide: 0 };

/** Where a document page opens. A request, like `PendingScroll`: whatever opens the page writes
 * one (`slice.ts`'s `navigate` and `travelTo`) and the page's mount serves it — a document page
 * replaces the diff pane, so every open *is* a mount and there is never a mounted page to watch a
 * change arrive on.
 *
 * The top of the page is a `position` of 0, served like any other, not an arm of its own. It used
 * to be one (`top`, served as nothing to do, since a fresh mount starts at 0), and "nothing to do"
 * left the page to whatever else moved it on the mount: the Summary's focused row scrolled itself
 * into view, so Back to a Summary left at the top with that row below the first screen came back
 * 337 px down. A page returned to is drawn where its return says, the top included. */
export type DocReturn = { kind: "position"; top: number } | { kind: "chapter"; layerId: string };

/** A `DocReturn` and the page that owes it. Named so a request made for one page can never be
 * served by the other: the two share this mechanism and this one field, and a Guide's chapter
 * landing served by the Summary would scroll a page that has no chapters to wherever an id
 * happened not to be. */
export type PageReturn = { page: DocPage; to: DocReturn };

/** Where a page opens when the reader *navigates* to it — `O`/`⇧O`, the rail's rows, stepping
 * back off the first chapter. For the Guide: the chapter they are in, else where they were. For
 * the Summary: where they were — it has no chapters to land on.
 *
 * Going back is the other way in, and it never asks this. Back (`lib/history.ts`) returns to
 * the exact position its entry recorded (`docPosition`), which is what makes a heading clicked
 * by accident undo to the line it was clicked from rather than to the top of its section. This
 * is the *hub* landing: a reader who walks to the Guide from chapter 9 wants chapter 9's section,
 * not the paragraph they read before they started chapter 1.
 *
 * Which is why the chapter is read here, at the moment of the open, rather than remembered. It
 * used to be remembered (`lastChapterId`, written on every solo and never cleared), and a
 * bookmark that outlives its visit wins arguments it should not be in: a reference followed
 * from the top of the page came back 5,000 px down, on a chapter left two moves earlier. With
 * no chapter soloed there is nothing better to offer than where they were.
 *
 * Until history replaced it there was a third input here: whether the reader was on a *trip*
 * (the document closed, and nothing navigated since), during which the exact position beat the
 * chapter. That one bit was the app guessing, at every open, whether the reader meant "back" or
 * "to the hub"; with a Back of its own, the reader says which, and the guess has no job left. */
export function planDocReturn(
  page: DocPage,
  tops: DocTops,
  activeLayerId: string | null,
): PageReturn {
  if (page === "guide" && activeLayerId !== null) {
    return { page, to: { kind: "chapter", layerId: activeLayerId } };
  }
  return { page, to: docPosition(tops[page]) };
}

/** An exact place on a page: what a history entry returns to, and the fallback of the other
 * plans. */
export function docPosition(top: number): DocReturn {
  return { kind: "position", top };
}

/** What a mount of `page` serves: the request it was opened with, or — on a bare remount, a tab
 * switched away from and back, or a request left for the other page — the position it last
 * reported. The same split `planScrollRestore` makes between an outstanding request and the
 * activation restore. */
export function docMountReturn(
  page: DocPage,
  request: PageReturn | null,
  tops: DocTops,
): DocReturn {
  return request !== null && request.page === page ? request.to : docPosition(tops[page]);
}

/** Coalesces a burst of scroll events into one slice write. Short so a switch
 * captures a near-current position, but non-zero so a fast scroll is not a write
 * per frame; the disk write-back is debounced separately. */
export const SCROLL_CAPTURE_DEBOUNCE_MS = 150;

export type ScrollCapture = {
  /** Record the latest scroll position; commits after the debounce window. */
  notify: (scrollTop: number) => void;
  /** Commit any pending position now — the unmount/tab-switch path, so the last
   * scroll before a switch is never dropped by an unfired debounce timer. */
  flush: () => void;
};

/** Leading-schedule, trailing-commit debounce, on the shared primitive (`shared/debounce.ts`)
 * that also backs the store's write-backs and main's session persist: the first `notify`
 * schedules, later ones only replace the pending value, and the timer fires once with the
 * latest. */
export function createScrollCapture(
  commit: (scrollTop: number) => void,
  delayMs: number = SCROLL_CAPTURE_DEBOUNCE_MS,
): ScrollCapture {
  const debouncer = createDebouncer<number>({ delayMs, onFire: commit });
  return {
    notify: (scrollTop) => debouncer.notify(scrollTop),
    flush: () => debouncer.flush(),
  };
}
