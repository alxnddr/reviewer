import type { DiffAnchor, DocPage, DocTops } from "./scroll";

// Back and forward, per tab, the way a browser does them — as values.
//
// What it replaced is worth saying, because the shape it had was reasonable and lost anyway.
// The overview (the page now called the Guide) used to be the one place a reader could come back
// to: closing it started a *trip*, the next navigation by the reader's own hand ended it, and while it was live a glass
// pill floated "← Back to overview" over the diff. That was one bit standing in for a history
// one entry deep, and the app had to guess at every click whether the reader meant a glance or
// a departure. It could not go back *within* the diff at all — a reference followed from line
// 40 to line 900 of the same review had no way back to 40 — and it could not go forward.
//
// So each session now keeps two stacks of places it has been (`History`), and every move that
// changes where the reader is pushes the place they were leaving (`recordStep`). Back and
// forward pop one stack onto the other (`travel`), and pushing anything new truncates the
// forward stack, as a browser does. The stacks are in memory only: a tab closed drops them with
// its slice, a relaunch starts empty, and nothing here reaches `persistedSession`. Start tabs
// have no slice and so no history.
//
// **What is a step** is decided by the store (`slice.ts`'s `navigate`), not here: every act
// that moves the reader goes through it, and it says whether this one is a *jump* (always a
// step) or a *walk* (a step only when it changes the surface or the soloed chapter — j/k and
// n/p inside one chapter are reading, like scrolling). This module only knows what a place is
// and how the stacks move.
//
// **Where each place was** is captured when the reader leaves it, never when they arrived:
// a place is worth returning to as it was last seen, scrolled to wherever reading had got to.
// The store cannot see a scroll position — the surfaces own them — so each mounted surface
// hands the store a *reader* of its live position (`LivePosition`), which the store calls at
// the moment of the move, before the commit that unmounts the surface. A debounced report would
// be up to a debounce stale at exactly the moment that matters, which is a click made the
// instant scrolling stopped.

/** One place the reader can be, with where they were in it. The Summary and the Guide are
 * each one page, so a pixel position on either is exact (`DocPage.tsx` says why a page is its
 * final height when the position is served). The Summary also keeps its focused row
 * (`commentId`, the one `N`/`P` move): a reader who leaves for the diff from one row and comes
 * back expects to stand on that row, and the diff they went to focuses whichever comment they
 * opened, which need not be it. And it keeps the rows that were open (`openFindings`), because
 * its pixel was measured on them: the session holds one set of open rows, not one per entry, so
 * without them an entry two moves back would serve its pixel on a page of another height —
 * rows opened or shut since — and land the reader somewhere they never were. The diff is many
 * things at once — which chapter is soloed, which file and comment have the focus — and its
 * scroll is a `DiffAnchor`, not a pixel total, for the reason that type states. `anchor` is null when the pane had not laid out (a diff
 * still loading), and the return then lands on the focused file. */
export type Place =
  | {
      kind: "summary";
      top: number;
      commentId: string | null;
      openFindings: ReadonlySet<string>;
    }
  | { kind: "guide"; top: number }
  | {
      kind: "diff";
      layerId: string | null;
      filePath: string | null;
      commentId: string | null;
      anchor: DiffAnchor | null;
    };

/** What a mounted surface reports when the store asks where it is. The surface says which one
 * it is so that a reader left registered across the swap of one surface for another can never
 * answer for the wrong one (`placeOf` checks). Discriminated by `kind`, as `Place` is, because
 * the store's location field is spelled `surface` and `navigation.test.ts` reads a `surface:`
 * key written outside the store as a location write. */
export type LivePosition =
  | { kind: "summary"; top: number }
  | { kind: "guide"; top: number }
  | { kind: "diff"; anchor: DiffAnchor | null };

/** The two stacks, nearest entry last in both. Readonly arrays replaced whole on every move, so
 * the slice's referential no-op guard sees a step as a change and a non-step as none. */
export type History = { back: readonly Place[]; forward: readonly Place[] };

export const NO_HISTORY: History = { back: [], forward: [] };

/** How deep either stack goes before its oldest entry falls off. A browser keeps more, but a
 * browser's entries are pages; these are places in one review, and a reader fifty moves deep has
 * long stopped navigating by Back. */
export const HISTORY_LIMIT = 50;

/** The slice fields a place is read from — structural, so this module does not import the store
 * that imports it. */
export type PlaceView = {
  surface: DocPage | "diff";
  docTops: DocTops;
  activeLayerId: string | null;
  selectedFilePath: string | null;
  activeCommentId: string | null;
  openFindings: ReadonlySet<string>;
};

/** Where the reader is: the surface on screen, and how far into it the live reader says they
 * are. With no live reader for that surface — it is not mounted, or the one registered belongs
 * to the surface being swapped out — a document page falls back to its last reported position
 * and the diff to no anchor, which are the best the slice alone knows. */
export function placeOf(view: PlaceView, live: LivePosition | null): Place {
  switch (view.surface) {
    case "summary": {
      const top = live?.kind === "summary" ? live.top : view.docTops.summary;
      return {
        kind: "summary",
        top: Math.max(0, Math.round(top)),
        commentId: view.activeCommentId,
        openFindings: view.openFindings,
      };
    }
    case "guide": {
      const top = live?.kind === "guide" ? live.top : view.docTops.guide;
      return { kind: "guide", top: Math.max(0, Math.round(top)) };
    }
    case "diff":
      return {
        kind: "diff",
        layerId: view.activeLayerId,
        filePath: view.selectedFilePath,
        commentId: view.activeCommentId,
        anchor: live?.kind === "diff" ? live.anchor : null,
      };
  }
}

/** Whether two places are the same one, scroll included. Used for both halves of "no dead
 * entries": a place is not pushed onto an identical one, and Back skips entries identical to
 * where the reader already stands — so no press of either button ever appears to do nothing. */
export function samePlace(a: Place, b: Place): boolean {
  switch (a.kind) {
    case "summary":
      return (
        b.kind === "summary" &&
        a.top === b.top &&
        a.commentId === b.commentId &&
        sameMembers(a.openFindings, b.openFindings)
      );
    case "guide":
      return b.kind === "guide" && a.top === b.top;
    case "diff":
      return (
        b.kind === "diff" &&
        a.layerId === b.layerId &&
        a.filePath === b.filePath &&
        a.commentId === b.commentId &&
        (a.anchor === null
          ? b.anchor === null
          : b.anchor !== null &&
            a.anchor.path === b.anchor.path &&
            a.anchor.offset === b.anchor.offset)
      );
  }
}

/** A step: the place being left goes on the back stack, and the forward stack is gone — a new
 * move after going back starts a new branch, as in a browser. The back stack keeps its newest
 * `HISTORY_LIMIT`. An identical place on top is not pushed twice, but the forward stack is still
 * dropped: the reader did navigate. */
export function recordStep(history: History, here: Place): History {
  const top = history.back.at(-1);
  const back =
    top !== undefined && samePlace(top, here) ? history.back : capped([...history.back, here]);
  if (back === history.back && history.forward.length === 0) {
    return history;
  }
  return { back, forward: [] };
}

export type HistoryDirection = "back" | "forward";

/** Going back or forward from `here`: the nearest entry in that direction that is not where the
 * reader already stands, and the stacks after the move — `here` onto the other stack. Null when
 * there is nowhere to go, which is also what the title bar's buttons are disabled on
 * (`canTravel`). Never pushes a step; the move *is* the history. */
export function travel(
  history: History,
  here: Place,
  direction: HistoryDirection,
): { history: History; to: Place } | null {
  const from = direction === "back" ? history.back : history.forward;
  let index = from.length - 1;
  while (index >= 0 && samePlace(from[index] as Place, here)) {
    index -= 1;
  }
  const to = from[index];
  if (to === undefined) {
    return null;
  }
  const rest = from.slice(0, index);
  const other = capped([...(direction === "back" ? history.forward : history.back), here]);
  return {
    history: direction === "back" ? { back: rest, forward: other } : { back: other, forward: rest },
    to,
  };
}

/** Whether there is anything in that direction — what the buttons and their tooltips read. A
 * stack holding only places identical to `here` would answer true and then travel nowhere; the
 * store cannot know `here` without asking a surface, and a button that re-asked on every render
 * would be calling into the DOM from a selector, so this is the honest cheap answer. */
export function canTravel(history: History, direction: HistoryDirection): boolean {
  return (direction === "back" ? history.back : history.forward).length > 0;
}

/** Whether two sets hold the same ids — the open rows compared as the page they draw, which a
 * set rebuilt by a toggle and toggled back is, though it is not the same object. */
export function sameMembers(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  return a.size === b.size && [...a].every((id) => b.has(id));
}

function capped(stack: readonly Place[]): readonly Place[] {
  return stack.length > HISTORY_LIMIT ? stack.slice(stack.length - HISTORY_LIMIT) : stack;
}
