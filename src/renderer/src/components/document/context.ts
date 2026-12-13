import { createContext } from "react";
import type { FigureFiles } from "@/lib/document-figures";
import type { HeadSource } from "@/lib/head-files";
import type { ProseLinks } from "@/components/Markdown";
import type { ChapterLinks } from "@/lib/chapter-link";
import type { FindingLinks } from "@/lib/finding-link";

// What a document-tier figure needs from the surface it is drawn on and cannot get from its own
// attributes: the diff it is cut from, the head it reads code outside the diff at, where a
// location may be followed to, the chapters a `<Chapter>` may open and the comments a
// `<Finding>` may open.
//
// A context rather than props because a tag is reached through react-markdown — `Markdown`
// renders the tree, and a tag's component is handed only what the mark carries
// (`components/document/tags.tsx`). Threading the diff through the `div`/`span` renderers into
// every component would put two arguments on a record every tag shares, for the one or two that
// draw code. It is provided by `Markdown` alone, from its own props, so a figure still reads
// only what its surface handed it — rows take props; this is the prop, delivered past a library
// that does not forward it. Nothing here reads the store.

export type DocumentFigures = {
  /** The whole loaded diff, not a soloed subset: a slice in a chapter's description may cut
   * from a file of another chapter, and the gate placed it against the whole diff. */
  files: FigureFiles;
  /** Every path in that diff once it has loaded — what tells a reference to a file outside the
   * diff (opened in a reader at the head) from one to a file another chapter shows (dead on a
   * soloed surface, as it always was). Null before it loads, and on a session narrowed to some
   * of the review's commits (`outsideDiffPaths` says why). */
  diffPaths: ReadonlySet<string> | null;
  /** Where files outside the diff — and a `<Code>`'s lines — are read; null where nothing can
   * be (a frozen review), which draws each such figure's quiet unavailable line. */
  head: HeadSource | null;
  /** Where a figure's location may be followed to, on a surface that navigates. */
  links: ProseLinks | undefined;
  /** The review's chapters and the way into one, on a surface that navigates; absent, a
   * `<Chapter>` reads as the words it holds. */
  chapters: ChapterLinks | undefined;
  /** The review's comments and the way into one, on a surface that navigates; absent, a
   * `<Finding>` draws its card without the door. */
  findings: FindingLinks | undefined;
};

/** Absent a provider, there is nothing to cut from: a figure draws its quiet unavailable line
 * rather than a frame that waits for a diff nobody will hand it. */
export const DocumentFiguresContext = createContext<DocumentFigures>({
  files: { phase: "unavailable" },
  diffPaths: null,
  head: null,
  links: undefined,
  chapters: undefined,
  findings: undefined,
});

/** Set inside the words of something the reader follows — a file chip, a `<Chapter>`, an
 * outbound link — where a second followable thing would be a button inside a button: invalid
 * DOM, and a click that bubbles into two navigations, the outer one arriving with the document
 * already closed by the inner — two steps in history for one click, the first of them a place
 * the reader never saw. The gate refuses that nesting
 * (`shared/document.ts`'s `nestedLinks`); this is the renderer's half, for an artifact nobody
 * gated, which must still draw and never throw: under it a reference or a `<Chapter>` is drawn
 * as its words alone. A context rather than a prop for `InFence`'s reason — react-markdown
 * hands an element no word about its ancestors. */
export const InLink = createContext(false);
