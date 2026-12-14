import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
  type RefObject,
} from "react";
import { assertNever } from "../../../shared/assert";
import { layerSectionDomId } from "@/components/OverviewLayerSection";
import { createScrollCapture, docMountReturn, type DocPage, type DocReturn } from "@/lib/scroll";
import { selectActiveSlice, useReviewStore } from "@/stores/review";

// The frame both document pages stand in — the Summary and the Guide — and the one scroll
// mechanism they share: a scroller that reports where it is while it is up, lends the store a
// reader of its live position for the moment it is left, and serves the place it owes the reader
// when it mounts. Two pages, one mechanism, so Back cannot return to one more exactly than to the
// other, and a fix to one is a fix to both.
//
// A page replaces the diff pane rather than floating over it: it is a stop in the review, not a
// modal — nothing is suspended behind it, and the rail beside it keeps working.

/** A page's scroll position: reported while it is up, read at the moment it is left, served
 * when it mounts.
 *
 * A page replaces the diff pane, so every way out of it unmounts it and every way back is a
 * fresh mount at 0. The overview (the Guide now) used to answer that with one effect — scroll
 * to the section of the chapter last soloed — which was right for a reader coming back from
 * reviewing that chapter and wrong for everyone else: `o`,`o` from 3,000 px came back at the
 * title, so did every prose reference (the most glance-shaped exit there is), and because the
 * bookmark was never cleared, a reference followed from the top of the page came back 5,000 px
 * down on a chapter left two moves earlier.
 *
 * Now the position is always recorded, per page, and where the mount lands is a plan the
 * *store* made when it opened the page, naming the page it is for (`PageReturn`). Two kinds of
 * open, two plans. Going *back* (the title bar's ‹, ⌘[) returns to the exact position the history
 * entry recorded when the reader left — which is read from this scroller itself at that moment
 * (`registerPlaceReader`), not from the debounced report below, because the click that leaves is
 * routinely made the instant scrolling stops. Going *to* a page (`O`, `⇧O`, the rail's rows) is
 * its hub landing: for the Guide the section of the chapter the reader is in, else where they
 * last were; for the Summary where they last were (`planDocReturn`). The plan is read once, at
 * mount: it is a request this mount owes, not a value the page follows, and nothing re-scrolls a
 * page somebody is reading.
 *
 * Pixels, not `{ section, offset }`. What made that a question is the mermaid fence, which used
 * to draw a beat after mount and move everything under it; `MermaidDiagram` now redraws a diagram
 * it has drawn before in its first render, and a Summary history entry carries the rows open when
 * it was recorded, which Back puts back on the session (`openFindings`) in the write that owes the
 * position, so by the time this layout effect runs the page is the height it was when the
 * position was recorded.
 *
 * Capture is the diff pane's (`createScrollCapture`: debounced, flushed on unmount so the last
 * scroll before a click is never lost), bound to the session this mounted for — the flush runs
 * *after* a tab switch has moved `activeSessionId` on. Each page is keyed per session in
 * `App.tsx` for the same reason.
 *
 * DOM-only, so untested by this repo's rule; every decision it acts on is in `lib/scroll.ts` and
 * the store, which are. */
function useDocPosition(page: DocPage): {
  ref: RefObject<HTMLDivElement | null>;
  onScroll: () => void;
} {
  const ref = useRef<HTMLDivElement>(null);
  const setDocTop = useReviewStore((state) => state.setDocTop);
  const registerPlaceReader = useReviewStore((state) => state.registerPlaceReader);
  const [mount] = useState(() => {
    const state = useReviewStore.getState();
    const slice = selectActiveSlice(state);
    const top = slice?.docTops[page] ?? 0;
    return {
      sessionId: state.activeSessionId,
      top,
      docReturn: slice === null ? null : docMountReturn(page, slice.docReturn, slice.docTops),
    };
  });

  useLayoutEffect(() => {
    const scroller = ref.current;
    if (scroller !== null && mount.docReturn !== null) {
      serveDocReturn(scroller, mount.docReturn, mount.top);
    }
  }, [mount]);

  const capture = useMemo(
    () =>
      createScrollCapture((top) => {
        if (mount.sessionId !== null) {
          setDocTop(page, top, mount.sessionId);
        }
      }),
    [mount, page, setDocTop],
  );
  useEffect(() => () => capture.flush(), [capture]);

  // The store's window onto this scroller, for the session this mounted for. Falls back to the
  // last report if the element is somehow gone, which is the best the slice knows anyway.
  useEffect(() => {
    if (mount.sessionId === null) {
      return;
    }
    return registerPlaceReader(mount.sessionId, () => ({
      kind: page,
      top: ref.current?.scrollTop ?? mount.top,
    }));
  }, [mount, page, registerPlaceReader]);

  return {
    ref,
    onScroll: () => {
      if (ref.current !== null) {
        capture.notify(ref.current.scrollTop);
      }
    },
  };
}

function serveDocReturn(scroller: HTMLElement, docReturn: DocReturn, top: number): void {
  switch (docReturn.kind) {
    case "position":
      scroller.scrollTop = docReturn.top;
      return;
    case "chapter": {
      // `getElementById`, never a selector: a layer id is data (`dom-ids.test.ts`). A chapter
      // with no section on the page falls back to where the reader was rather than the top.
      const section = document.getElementById(layerSectionDomId(docReturn.layerId));
      if (section === null) {
        scroller.scrollTop = top;
      } else {
        section.scrollIntoView({ block: "start" });
      }
      return;
    }
    default:
      return assertNever(docReturn);
  }
}

type DocPageFrameProps = {
  page: DocPage;
  children: ReactNode;
  /** Laid over the page, outside the scroller — the Guide's island. */
  overlay?: ReactNode;
};

/** One document page: its scroller, its centred reading column, and whatever floats over it. */
export function DocPageFrame({ page, children, overlay }: DocPageFrameProps): ReactElement {
  const doc = useDocPosition(page);
  return (
    <div className="relative flex h-full flex-col bg-diff-surface">
      {/* No header bar. Every other surface opens with one because it has something only a
          bar can say — which diff, which chapter. A page had a label the rail's own selected
          row already carries and the page's title repeats two lines down; a bar whose every
          part is said elsewhere on the same screen is a rule with chrome attached. The page
          simply starts, and the extra top inset stands in for the bar's height so the title
          still clears the window's chrome. */}
      {/* tabIndex -1, not 0: the page is not a Tab stop of its own (the reader would land on
          a whole page before reaching its first link), but it is F6's landing spot for this
          screen, and focusing a scroll container is what gives PgDn and the arrows something
          to scroll. */}
      <div
        ref={doc.ref}
        onScroll={doc.onScroll}
        data-doc-page={page}
        tabIndex={-1}
        // A size container so the body's diagrams can measure the pane they break out into
        // (`[data-diagram-room]` in index.css, `inlineBox` in lib/diagram-view.ts).
        className="@container min-h-0 flex-1 overflow-y-auto outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
      >
        {/* Centred, unlike every other surface in the app: this one is a document, and a
            reading column pinned to the left edge of a wide pane leaves the page looking
            like it failed to load the rest of itself. On a narrow pane the margins fall to
            the padding and it reads exactly as it did before. */}
        {/* pb-28 is the Guide's island's own height plus its inset plus air: the end of the
            page has to be able to scroll clear of the pill, or the last thing a reader
            reaches is permanently half-covered by the control that took them there. The
            Summary keeps the same foot so the two pages end alike. */}
        {/* A short window keeps half the inset: the title still clears the chrome, and the
            page's first screen has the room for what it is for (`SummaryScreen.tsx`). */}
        <div className="mx-auto max-w-3xl px-6 pt-10 pb-28 select-text short:pt-5">{children}</div>
      </div>
      {overlay}
    </div>
  );
}
