import { EXTENSION_TO_FILE_FORMAT, type SupportedLanguages } from "@pierre/diffs";
import { filesByAnchorPath, type PatchFile } from "../../../shared/diff/patch";
import { fnv1a } from "../../../shared/fingerprint";
import type { ReferenceSpan } from "../../../shared/markdown";
import { fileLines, headFileOf } from "../../../shared/head-file";
import type { CompareMode } from "../../../shared/document-components";
import type { ReviewAnchor } from "../../../shared/review";
import {
  compareColumns,
  compareFigure,
  diffSlice,
  headExcerpt,
  hunkLines,
  type CompareColumns,
  type CompareFigure,
  type CompareSide,
  type DiffSlice,
  type HeadExcerpt,
} from "./diff/slice";
import type { HeadSource, HeadText } from "./head-files";
import type { DiffState } from "./load-state";

// The decisions behind the code the document tier draws — a `<Diff>` slice and a highlighted
// fence — with nothing of React or the DOM in them, so they are tested under node
// (`components/document/DiffSlice.tsx` and `CodeFence.tsx` are the effectful halves).
//
// Both are drawn by `@pierre/diffs` inside the worker pool the diff pane uses, so code in the
// overview is highlighted by the same grammars in the same theme as code in the diff, and a
// reader never meets two renderings of one language. Both reserve their height from their line
// count before the library has drawn a row: the overview's scroll return lands on a position
// in pixels (`lib/scroll.ts`), which is only the right place if the page is its final height
// when it mounts — the precedent is `MermaidDiagram`'s recall of a diagram it already drew.

/** The diff a document's figures are cut from, as the surface knows it: still coming, here, or
 * not coming at all (git failed, or the patch would not parse). Three states rather than a
 * nullable list, because "not yet" reserves the figure's height and "never" draws a quiet
 * line in its place — and a figure that waited forever for a diff that failed would hold a
 * blank frame open for the whole session. */
export type FigureFiles =
  | { phase: "loading" }
  /** `whole` is whether `files` is the review's whole diff — false when the reader narrowed the
   * session to some of its commits (`reviewSubrange`), which loads the diff of those alone. */
  | { phase: "loaded"; files: readonly PatchFile[]; whole: boolean }
  | { phase: "unavailable" };

/** A session's diff phase as the figures read it. `idle` is a load not yet begun, which is a
 * load coming; an `empty` diff is loaded and simply carries no file to cut from. `narrowed` is
 * whether the session shows a subrange of the review's commits rather than its whole diff. */
export function figureFiles(diff: DiffState | null, narrowed: boolean): FigureFiles {
  if (diff === null) {
    return { phase: "loading" };
  }
  switch (diff.phase) {
    case "idle":
    case "loading":
      return { phase: "loading" };
    case "loaded":
      return { phase: "loaded", files: diff.files, whole: !narrowed };
    case "empty":
      return { phase: "loaded", files: [], whole: !narrowed };
    case "unreadable":
    case "failed":
      return { phase: "unavailable" };
  }
}

/** The paths that tell a reference to a file *outside the review's diff* — unchanged, so opened
 * in a reader at the head (`components/document/OutsideReference.tsx`) — from one to a file the
 * surface merely does not show, which stays dead. Null when the surface cannot tell the two
 * apart, and then every reference it does not show stays dead:
 *
 * - while the diff is still coming, or never will;
 * - when the session is narrowed to some of its commits. The gate decided "outside the diff"
 *   against the review's whole range, and a file that changes only in the commits left out is
 *   missing from the loaded diff without being unchanged — opening it at the head under
 *   "Unchanged by this diff" would say something false about it. */
export function outsideDiffPaths(figures: FigureFiles): ReadonlySet<string> | null {
  return figures.phase === "loaded" && figures.whole
    ? new Set(figures.files.map((file) => file.path))
    : null;
}

/** The most rows a figure reserves while its lines are still coming. A reservation is read off
 * the authored range, and the only bound on a range is `Number.isSafeInteger`: an artifact
 * nobody gated, or a hand-edited one, with `<Diff at='a.ts:1-99999999' />` would otherwise reserve
 * about two billion pixels until the plan settled, and the overview's scroll height — and any
 * position served from it in that window (`lib/scroll.ts`) — would be garbage. The ceiling is
 * far past anything a reader means to scroll through in prose: the gate already warns past
 * `DIFF_SLICE_LINE_BUDGET` (40 rows), and a whole-file excerpt is cut at 200. A real figure
 * longer than this grows by the difference on mount, which is the cost of a floor rather than
 * a guess. Only reservations are clamped; a drawn figure is as tall as its rows. */
export const MAX_RESERVED_ROWS = 500;

/** The rows a range reserves before its lines arrive: its length, up to `MAX_RESERVED_ROWS`. */
function reservedRows(span: ReferenceSpan): number {
  return Math.min(span.endLine - span.startLine + 1, MAX_RESERVED_ROWS);
}

/** A comment's anchor as a slice: the lines a finding is about, for the Summary's open row. The
 * one difference from a tag's location is the path: an anchor authored before a rename names the
 * old path and still places on the renamed file (`filesByAnchorPath`, the anchoring rule), where
 * a tag names the current path alone. So the file is looked up the way the anchor is placed and
 * the slice is then the tag's own (`planSlice`), with the same reservation while the diff is
 * coming and the same refusal on a narrowed session. */
export function planAnchorSlice(figures: FigureFiles, anchor: ReviewAnchor): SlicePlan {
  const path =
    figures.phase === "loaded"
      ? (filesByAnchorPath(figures.files).get(anchor.file)?.path ?? anchor.file)
      : anchor.file;
  return planSlice(figures, path, {
    side: anchor.side,
    startLine: anchor.startLine,
    endLine: anchor.endLine,
  });
}

/** What a `<Diff>` tag draws. `loading` carries the rows to reserve — the range's own length
 * (up to `MAX_RESERVED_ROWS`), the best guess there is before the diff arrives; `missing` is a range the loaded diff cannot
 * show (drifted since the gate placed it, or never gated); `unavailable` is a surface with no
 * diff to cut from at all. */
export type SlicePlan =
  | { kind: "loading"; rows: number }
  | { kind: "drawn"; slice: DiffSlice }
  | { kind: "missing" }
  | { kind: "unavailable" };

/** A tag's location against the surface's diff. The file is found by its current path alone —
 * the gate's rule for a tag location (`tools/review-validator.ts`), so what the gate placed is
 * what is drawn.
 *
 * A diff that is not the review's *whole* diff is no diff to cut from: on a session narrowed to
 * some of its commits both sides are numbered against that subrange (the old side from the first
 * selected commit's parent, the new side at the last selected commit), while the gate placed the
 * location against the whole range. A narrowed hunk that happened to cover the numbers would
 * hand back lines of another version under the authored numbers, and the figure would show the
 * wrong code without a word — so it is `unavailable`, as `outsideDiffPaths` is null there for
 * the same mismatch. */
export function planSlice(figures: FigureFiles, path: string, span: ReferenceSpan): SlicePlan {
  switch (figures.phase) {
    case "loading":
      return { kind: "loading", rows: reservedRows(span) };
    case "unavailable":
      return { kind: "unavailable" };
    case "loaded": {
      if (!figures.whole) {
        return { kind: "unavailable" };
      }
      const file = figures.files.find((candidate) => candidate.path === path);
      const slice = file === undefined ? null : diffSlice(file, span);
      return slice === null ? { kind: "missing" } : { kind: "drawn", slice };
    }
  }
}

/** What lines read at the review's head draw — a `<Code>` excerpt, or the reader a reference to
 * a file outside the diff opens (`lib/head-files.ts`). `loading` carries the rows to reserve,
 * which for a range is exactly the rows it will draw (an excerpt is context, one row a line —
 * up to `MAX_RESERVED_ROWS`), so
 * the figure is its final height before the read lands. `drawn` says how many lines the file has
 * when only its first ones are shown (`total`, else null). The three misses are the gate's own
 * (`HeadMiss`), for an artifact nobody gated or a head that moved; `unavailable` is a session with
 * no repository to read (`noCheckout`: a frozen review) or a read git could not make (`unread`). */
export type ExcerptPlan =
  | { kind: "loading"; rows: number }
  | { kind: "drawn"; excerpt: HeadExcerpt; total: number | null }
  | { kind: "absent" }
  | { kind: "binary" }
  | { kind: "beyond"; lines: number }
  | { kind: "unavailable"; why: "noCheckout" | "unread" };

/** How much of a file a whole-file reference outside the diff shows: its opening, where a reader
 * deciding what the file is looks first. A reader is a popover, not the file — the full text is
 * one editor away — and a figure of thousands of rows would cost the highlighter for no one. */
export const WHOLE_FILE_EXCERPT_LINES = 200;

/** Lines of `path` at the head against what the read has come back with. `span` null is the whole
 * file, cut to its first `WHOLE_FILE_EXCERPT_LINES`. */
export function planExcerpt(
  source: HeadSource | null,
  text: HeadText,
  path: string,
  span: ReferenceSpan | null,
): ExcerptPlan {
  if (source === null) {
    return { kind: "unavailable", why: "noCheckout" };
  }
  switch (text.kind) {
    case "loading":
      return {
        kind: "loading",
        rows: span === null ? WHOLE_FILE_EXCERPT_LINES : reservedRows(span),
      };
    case "failed":
      return { kind: "unavailable", why: "unread" };
    case "absent":
      return { kind: "absent" };
    case "present": {
      const file = headFileOf(text.text);
      if (file.kind === "binary") {
        return { kind: "binary" };
      }
      const range: ReferenceSpan = span ?? {
        side: "additions",
        startLine: 1,
        endLine: Math.min(file.lines, WHOLE_FILE_EXCERPT_LINES),
      };
      const excerpt =
        range.endLine < range.startLine ? null : headExcerpt(source, path, text.text, range);
      if (excerpt === null) {
        return { kind: "beyond", lines: file.lines };
      }
      return {
        kind: "drawn",
        excerpt,
        total: span === null && file.lines > range.endLine ? file.lines : null,
      };
    }
  }
}

/** Where one side of a `<Compare>` is read from — the gate's `lines` rule
 * (`shared/document-components.ts`), in the gate's order (`tools/review-validator.ts`):
 *
 * - `diff`: inside one hunk of a file in the loaded diff, on either side — read from the patch,
 *   so a frozen review draws it with no repository;
 * - `head`: any other additions-side range, read at the review's head (`lib/head-files.ts`) —
 *   for a changed file that is its new text, which is what the additions side is;
 * - `missing`: an old-side range no hunk covers, which no read the app makes can reach;
 * - `loading` / `unavailable`: the diff that decides between the first two is still coming, or
 *   never will — then an old-side range has nowhere to be read, and a new-side one is read at
 *   the head, where it would have been read anyway once it was not in a hunk.
 *
 * A loaded diff that is not the review's whole one (a session narrowed to some of its commits)
 * counts as `unavailable`, for `planSlice`'s reason: its hunks are numbered against the subrange,
 * not the range the gate placed against, so a hunk covering the span may hold another version's
 * lines. The head is still the head, so a new-side span is read there, at the authored numbers. */
export type CompareSource =
  | { kind: "diff"; lines: string[] }
  | { kind: "head" }
  | { kind: "missing" }
  | { kind: "loading" }
  | { kind: "unavailable" };

export function compareSource(
  figures: FigureFiles,
  path: string,
  span: ReferenceSpan,
): CompareSource {
  switch (figures.phase) {
    case "loading":
      return { kind: "loading" };
    case "unavailable":
      return span.side === "additions" ? { kind: "head" } : { kind: "unavailable" };
    case "loaded": {
      if (!figures.whole) {
        return span.side === "additions" ? { kind: "head" } : { kind: "unavailable" };
      }
      const file = figures.files.find((candidate) => candidate.path === path);
      const lines = file === undefined ? null : hunkLines(file, span);
      if (lines !== null) {
        return { kind: "diff", lines };
      }
      return span.side === "additions" ? { kind: "head" } : { kind: "missing" };
    }
  }
}

/** One side of a `<Compare>` once its source has answered: its lines, or why there are none
 * yet (`loading`, with the rows to reserve — the range's length, up to `MAX_RESERVED_ROWS`) or
 * ever. */
export type CompareSideText =
  | { kind: "lines"; side: CompareSide }
  | { kind: "loading"; rows: number }
  | { kind: "missing" }
  | { kind: "unavailable"; why: "noCheckout" | "unread" | "noDiff" };

/** A side's lines from its source and, for a side read at the head, what the read has come back
 * with. A range that runs past the head file's end is cut to it, as an excerpt is; one that
 * starts past it, or a file that is not there or not text, is `missing` — the gate refuses each
 * (`HeadMiss`), so they reach here only from an artifact nobody gated or a head that moved. */
export function compareSideText(
  source: CompareSource,
  head: HeadSource | null,
  text: HeadText,
  path: string,
  span: ReferenceSpan,
): CompareSideText {
  const rows = reservedRows(span);
  switch (source.kind) {
    case "diff":
      return { kind: "lines", side: { path, startLine: span.startLine, lines: source.lines } };
    case "loading":
      return { kind: "loading", rows };
    case "missing":
      return { kind: "missing" };
    case "unavailable":
      return { kind: "unavailable", why: "noDiff" };
    case "head":
      break;
  }
  if (head === null) {
    return { kind: "unavailable", why: "noCheckout" };
  }
  switch (text.kind) {
    case "loading":
      return { kind: "loading", rows };
    case "failed":
      return { kind: "unavailable", why: "unread" };
    case "absent":
      return { kind: "missing" };
    case "present": {
      if (headFileOf(text.text).kind === "binary") {
        return { kind: "missing" };
      }
      const all = fileLines(text.text);
      if (span.startLine > all.length) {
        return { kind: "missing" };
      }
      const lines = all.slice(span.startLine - 1, Math.min(span.endLine, all.length));
      return { kind: "lines", side: { path, startLine: span.startLine, lines } };
    }
  }
}

/** What a `<Compare>` draws. `loading` reserves the taller side's rows — a comparison of two
 * ranges is mostly the same lines (that is why they are compared), so it draws about as many
 * rows as its longer side, and a few more where they differ; the figure grows by those few on
 * mount, never by the whole of the other side. In side-by-side mode the taller side is exactly
 * the rows drawn, before wrapping. `drawn` is the diff of one against the other (`mode='diff'`);
 * `columns` is the two side by side (`mode='side'`). */
export type ComparePlan =
  | { kind: "loading"; rows: number }
  | { kind: "drawn"; figure: CompareFigure }
  | { kind: "columns"; columns: CompareColumns }
  | { kind: "missing" }
  | { kind: "unavailable"; why: "noCheckout" | "unread" | "noDiff" };

/** The two sides together, drawn the way `mode` asks. A side that cannot be drawn decides the
 * figure before one still loading does: a comparison with half its lines is no comparison, and a
 * figure that reserved space for a read and then showed a sentence would move the page for
 * nothing. The mode decides only what two sets of lines become — which side is missing, loading
 * or unavailable is the same question either way. */
export function planCompare(
  left: CompareSideText,
  right: CompareSideText,
  mode: CompareMode,
): ComparePlan {
  for (const side of [left, right]) {
    if (side.kind === "missing") {
      return { kind: "missing" };
    }
  }
  for (const side of [left, right]) {
    if (side.kind === "unavailable") {
      return { kind: "unavailable", why: side.why };
    }
  }
  if (left.kind === "lines" && right.kind === "lines") {
    switch (mode) {
      case "diff": {
        const figure = compareFigure(left.side, right.side);
        return figure === null ? { kind: "missing" } : { kind: "drawn", figure };
      }
      case "side": {
        const columns = compareColumns(left.side, right.side);
        return columns === null ? { kind: "missing" } : { kind: "columns", columns };
      }
    }
  }
  const length = (side: CompareSideText): number => {
    switch (side.kind) {
      case "lines":
        return side.side.lines.length;
      case "loading":
        return side.rows;
      case "missing":
      case "unavailable":
        return 0;
    }
  };
  return { kind: "loading", rows: Math.max(length(left), length(right)) };
}

/** The line marker a location wears — `:12`, `:12-20` — the grammar's own spelling, so what
 * the reader sees is what the author typed and what an editor or a shell would take. The side
 * is deliberately not printed: it steers where a chip lands and which lines a figure cuts, and
 * `@deletions` in the middle of a sentence spends four words' worth of room on a distinction
 * the destination shows for itself. Shared by a reference's chip (`Markdown`) and a figure's
 * caption (`FigureCaption`), which name a location the same way. */
export function lineMarker(span: ReferenceSpan): string {
  return span.startLine === span.endLine
    ? `:${span.startLine}`
    : `:${span.startLine}-${span.endLine}`;
}

/** The languages a fence's info string may name directly — every one the library can infer
 * from a file extension. */
const LANGUAGES = new Set<string>(
  Object.values(EXTENSION_TO_FILE_FORMAT).filter((value) => value !== undefined),
);

/** The grammar a fence asks for, or null for one the app draws as plain text: no info string,
 * `text`, or a name it does not know. Read as the library reads a filename — an extension
 * (`ts`, `py`, `rs`, `sh`) or a language id (`typescript`, `python`, `rust`) — so a fence
 * highlights under exactly the names a file in the diff would. A name outside both is not
 * guessed at: an unknown grammar asked of the highlighter is a failed resolve in a worker,
 * and the plain fence is what the reader had before. */
export function fenceLanguage(info: string | null): SupportedLanguages | null {
  const name = info?.trim().toLowerCase() ?? "";
  if (name === "" || name === "text" || name === "plaintext") {
    return null;
  }
  const byExtension = EXTENSION_TO_FILE_FORMAT[name];
  if (byExtension !== undefined && byExtension !== "text") {
    return byExtension;
  }
  // The set's members are the map's own values, so a hit is a `SupportedLanguages`.
  return LANGUAGES.has(name) ? (name as SupportedLanguages) : null;
}

/** A fence's text without the newline remark ends every code block with — the line count of
 * the figure is the count of the author's lines, not one more. */
export function fenceContents(text: string): string {
  return text.replace(/\r?\n$/u, "");
}

/** How many rows a fence draws. */
export function fenceRows(text: string): number {
  return fenceContents(text).split("\n").length;
}

/** A fence's highlight-cache key. The worker pool caches a highlighted file by this key alone,
 * so it is taken over everything the highlight depends on — the grammar and the text — and an
 * edited fence or the same text under another grammar is a new entry, never a stale one. A
 * 32-bit hash plus the length; a collision would show one fence's colours on another's text for
 * as long as the cache holds it, which is the whole of its cost. */
export function fenceCacheKey(language: SupportedLanguages, text: string): string {
  return `fence:${language}:${text.length}:${fnv1a(text).toString(36)}`;
}

/** The vertical padding Pierre draws around a code body — its `--diffs-gap-fallback` (8px) above
 * the first row and below the last — which a reservation adds to the rows themselves. */
export const FIGURE_PADDING_PX = 16;

/** The height to reserve for a figure of `rows` rows, in pixels — the rows at the diff's own
 * line height (the setting the pane is drawn at) plus the frame's vertical padding. A floor,
 * not a fixed height: wrapped lines draw taller, and the figure grows to them. */
export function reservedHeight(rows: number, lineHeight: number, padding: number): number {
  return rows * lineHeight + padding;
}
