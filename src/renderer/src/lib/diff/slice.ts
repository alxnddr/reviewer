import type { FileDiffMetadata, Hunk, SelectedLineRange } from "@pierre/diffs";
import { diffArrays } from "diff";
import { hunksCoverRange } from "../../../../shared/diff/anchor";
import { parsePatch, type PatchFile } from "../../../../shared/diff/patch";
import { walkFileLines, type WalkedLine } from "../../../../shared/diff/walk";
import { fileLines } from "../../../../shared/head-file";
import { fnv1a } from "../../../../shared/fingerprint";
import type { ReferenceSpan } from "../../../../shared/markdown";
import type { LineSpan, ReviewSide } from "../../../../shared/review";
import type { DiffStyle } from "@/stores/ui-prefs";

// A `<Diff at='path:12-30' />` slice: the lines of one hunk a document-tier tag names, cut out
// of the loaded diff as a patch of their own, so `@pierre/diffs` draws them exactly as it draws
// the diff pane — same highlighter, same worker pool, same gutters, same split or unified.
//
// The slice is **synthesised patch text, parsed** — never a `FileDiffMetadata` edited by hand.
// The metadata is Pierre's, a moving beta's internal shape (line arrays, block indices, hunk
// counts that have to agree with each other); a hand-trimmed copy is one upstream field away
// from a hunk whose rows and arrays disagree, which renders garbage or throws inside the
// shadow root. Patch text is the format the library promises to read, and `parsePatch` is the
// one seam the app already parses every diff through — so the slice is a diff like any other,
// with a cache key of its own.
//
// Which rows a slice holds. The range names lines on one side (additions unless it says
// `@deletions`), and the gate holds it inside one hunk (`resolveAnchor`'s rule). The slice is
// that side's lines, plus the other side's rows that belong *among* them — a reader shown three
// new lines and not the line they replaced has been shown half the change:
//
//   - a change block brings the other-side rows that *face* its in-range lines — the same
//     index-within-block pairing Pierre draws split rows by, so a row of the slice is a row of
//     the pane — plus the rest of the other side where the range reaches an end of the block:
//     a range that starts at the block's first own-side line takes the other side from its
//     start, one that reaches its last takes it to its end. So a range over a whole change
//     shows the whole replacement (the old line `return null` comes with the new lines that
//     replaced it), and three lines out of the middle of a sixty-line rewrite show the three
//     old lines beside them — not all sixty, which would make a figure of the rewrite the
//     author did not choose, twenty times taller than the height reserved for it;
//   - a change with no own-side rows at all (a pure deletion, on an additions range) comes when
//     it sits strictly *inside* the range — between two of its lines — and not when it only
//     touches an end, which is a neighbour's change, not this range's;
//   - a context line is one row with a number on each side, and comes when its own-side
//     number is in range.
//
// Read off `walkFileLines`, the one walk over a hunk (`shared/diff/walk.ts`), rather than off
// the hunk's blocks: the walk's documented order — each block's deletions-side rows, then its
// additions-side rows — is enough to regroup the rows into the blocks they came from, and a
// second reader of `hunkContent` is exactly what that module exists to prevent.

/** What the slice's patch text came to, before the parse: the text, and the facts about it the
 * view needs without the parse — how many rows it draws each way (what its height is reserved
 * from) and how many changed lines each side carries (whether split has two columns to show). */
export type SlicePatch = {
  text: string;
  rows: { unified: number; split: number };
  changed: { deletions: number; additions: number };
};

/** A slice ready to draw: the parsed file, under its own cache key, and its patch's facts. */
export type DiffSlice = Omit<SlicePatch, "text"> & { fileDiff: FileDiffMetadata };

/** One block of the hunk, regrouped from the walk: its deletions-side rows and its
 * additions-side rows, in file order. A context block holds the same lines on both. */
type Block = { kind: "context" | "change"; deletions: WalkedLine[]; additions: WalkedLine[] };

/** The hunk's rows, regrouped into the blocks the walk emitted them from. A new block starts
 * where the kind changes, or where a deletions-side row follows an additions-side one — the
 * walk emits each block's deletions-side rows first, so that is the boundary between two. */
function blocksOf(file: FileDiffMetadata, hunk: Hunk): Block[] {
  const blocks: Block[] = [];
  // One hunk walked on its own — the walk is the same, only the hunks it is handed differ (the
  // precedent is `lib/editor-target.ts`'s `newFileLine`). A walk, never a render: nothing
  // draws this object.
  walkFileLines({ ...file, hunks: [hunk] }, (line) => {
    const kind = line.kind === "context" ? "context" : "change";
    let block = blocks.at(-1);
    if (
      block === undefined ||
      block.kind !== kind ||
      (line.side === "deletions" && block.additions.length > 0)
    ) {
      block = { kind, deletions: [], additions: [] };
      blocks.push(block);
    }
    (line.side === "deletions" ? block.deletions : block.additions).push(line);
  });
  return blocks;
}

function other(side: ReviewSide): ReviewSide {
  return side === "additions" ? "deletions" : "additions";
}

/** The other-side rows of a change block that belong to the range's in-range rows on `own`
 * (the header's first rule): those at the same offsets within the block, widened to the other
 * side's start when the range holds the block's first own-side row and to its end when it holds
 * the last. The in-range rows are contiguous — a range is, and a block's rows on one side are
 * consecutive lines — so the first and last in-range offsets bound them. */
function facingRows(
  block: Block,
  own: ReviewSide,
  inRange: (line: WalkedLine) => boolean,
): WalkedLine[] {
  const ownRows = block[own];
  const otherRows = block[other(own)];
  const first = ownRows.findIndex((line) => inRange(line));
  if (first === -1) {
    return [];
  }
  const last = ownRows.findLastIndex((line) => inRange(line));
  const end = last === ownRows.length - 1 ? otherRows.length : last + 1;
  return otherRows.slice(first, end);
}

/** One row of the slice in patch order: a context line (with its two copies), or a changed
 * line on one side. */
type Row =
  | { kind: "context"; deletion: WalkedLine; addition: WalkedLine }
  | { kind: "change"; line: WalkedLine };

/** What a span selects from a hunk: its rows in patch order, how many rows split draws for
 * them, and where each side's first selected row sits — the line *after which* it comes, which
 * is what a side with no row of its own is written as in the `@@` header. */
type Selection = { rows: Row[]; split: number; after: Record<ReviewSide, number> };

/** The rows a span selects from a hunk's blocks (the header's three rules). The cursors are the
 * line each side's next row would carry, advanced block by block from the hunk's header, so a
 * block with no rows on a side still knows where on that side it sits. */
function selectRows(hunk: Hunk, blocks: readonly Block[], span: ReferenceSpan): Selection {
  const own = span.side;
  const inRange = (line: WalkedLine): boolean =>
    line.lineNumber >= span.startLine && line.lineNumber <= span.endLine;
  const rows: Row[] = [];
  let split = 0;
  const cursor: Record<ReviewSide, number> = {
    deletions: hunk.deletionStart,
    additions: hunk.additionStart,
  };
  let after: Record<ReviewSide, number> | null = null;
  for (const block of blocks) {
    const before = rows.length;
    const atStart = { ...cursor };
    if (block.kind === "context") {
      for (const [offset, deletion] of block.deletions.entries()) {
        const addition = block.additions[offset];
        const ownCopy = own === "additions" ? addition : deletion;
        if (addition !== undefined && ownCopy !== undefined && inRange(ownCopy)) {
          rows.push({ kind: "context", deletion, addition });
          split += 1;
        }
      }
    } else {
      const ownIn = block[own].filter(inRange);
      // A change with nothing on the range's side sits between the line before the cursor and
      // the cursor; it belongs to the range only when both are in it.
      const sitsInside =
        block[own].length === 0 &&
        atStart[own] - 1 >= span.startLine &&
        atStart[own] <= span.endLine;
      if (ownIn.length > 0 || sitsInside) {
        const otherRows = sitsInside ? block[other(own)] : facingRows(block, own, inRange);
        const deletions = own === "deletions" ? ownIn : otherRows;
        const additions = own === "additions" ? ownIn : otherRows;
        // A patch writes a change's deletions before its additions, whichever side the range
        // was cut from.
        for (const line of [...deletions, ...additions]) {
          rows.push({ kind: "change", line });
        }
        split += Math.max(deletions.length, additions.length);
      }
    }
    if (after === null && rows.length > before) {
      after = { deletions: atStart.deletions - 1, additions: atStart.additions - 1 };
    }
    cursor.deletions += block.deletions.length;
    cursor.additions += block.additions.length;
  }
  return {
    rows,
    split,
    after: after ?? { deletions: hunk.deletionStart - 1, additions: hunk.additionStart - 1 },
  };
}

/** One line of patch text: the marker, the line, and git's no-newline note when the file's last
 * line had no terminator (Pierre keeps each line's own terminator in its arrays). */
function patchLine(marker: string, text: string | undefined): string {
  const value = text ?? "";
  return value.endsWith("\n")
    ? `${marker}${value}`
    : `${marker}${value}\n\\ No newline at end of file\n`;
}

/** A side's `@@` numbers: its first row's line and how many rows it has — or, for a side the
 * slice carries no row of, git's own spelling of an empty side: the line *after which* the
 * other side's lines sit, with a count of zero. */
function headerRange(numbers: readonly number[], emptyAfter: number): string {
  const first = numbers[0];
  return first === undefined ? `${Math.max(0, emptyAfter)},0` : `${first},${numbers.length}`;
}

/** The hunk of `file` that covers the span on its side — the same single-hunk rule an anchor is
 * placed by (`hunksCoverRange`), asked one hunk at a time so the answer is the hunk itself. */
function coveringHunk(file: FileDiffMetadata, span: ReferenceSpan): Hunk | undefined {
  const anchor = { file: "", ...span };
  return file.hunks.find((hunk) => hunksCoverRange([hunk], anchor));
}

/** The patch text for a span of one file, or null when no single hunk of the file covers it
 * (a range that drifted, or an artifact nobody gated). The file header names the file by its
 * path on both sides: the slice is a picture of lines, and a rename or a new-file header would
 * only change how Pierre frames it, not what it shows. */
export function slicePatch(file: PatchFile, span: ReferenceSpan): SlicePatch | null {
  const { fileDiff } = file;
  const hunk = coveringHunk(fileDiff, span);
  if (hunk === undefined) {
    return null;
  }
  const { rows, split, after } = selectRows(hunk, blocksOf(fileDiff, hunk), span);
  if (rows.length === 0) {
    return null;
  }

  const deletionNumbers: number[] = [];
  const additionNumbers: number[] = [];
  const body: string[] = [];
  const changed = { deletions: 0, additions: 0 };
  for (const row of rows) {
    if (row.kind === "context") {
      deletionNumbers.push(row.deletion.lineNumber);
      additionNumbers.push(row.addition.lineNumber);
      body.push(patchLine(" ", fileDiff.additionLines[row.addition.index]));
    } else if (row.line.side === "deletions") {
      deletionNumbers.push(row.line.lineNumber);
      changed.deletions += 1;
      body.push(patchLine("-", fileDiff.deletionLines[row.line.index]));
    } else {
      additionNumbers.push(row.line.lineNumber);
      changed.additions += 1;
      body.push(patchLine("+", fileDiff.additionLines[row.line.index]));
    }
  }

  const header = `@@ -${headerRange(deletionNumbers, after.deletions)} +${headerRange(additionNumbers, after.additions)} @@`;
  const path = file.path;
  const text = [
    `diff --git a/${path} b/${path}\n`,
    `--- a/${path}\n`,
    `+++ b/${path}\n`,
    `${header}\n`,
    ...body,
  ].join("");
  return { text, rows: { unified: rows.length, split }, changed };
}

/** The prefix a slice's patch is parsed under. `parsePatch` requires one so no two renders can
 * share a highlight-cache entry by file name (`shared/diff/patch.ts`); a slice's is its source
 * file's own key — unique per session and load — plus the span, so two slices of one file, or
 * one slice and the full file in the diff pane, are never each other's cached rows. */
export function sliceCacheKey(file: PatchFile, span: ReferenceSpan): string {
  const source = file.fileDiff.cacheKey ?? file.path;
  return `${source}~slice:${span.side}:${span.startLine}-${span.endLine}`;
}

/** A span of one file as a drawable slice, or null when it does not place in the file. */
export function diffSlice(file: PatchFile, span: ReferenceSpan): DiffSlice | null {
  const patch = slicePatch(file, span);
  if (patch === null) {
    return null;
  }
  const parsed = parsePatch(patch.text, sliceCacheKey(file, span))[0];
  return parsed === undefined
    ? null
    : { fileDiff: parsed.fileDiff, rows: patch.rows, changed: patch.changed };
}

/** The layout a slice is drawn in: the reader's split ⇄ unified choice, except where split has
 * only one column to fill — a slice whose changes are all on one side (an insertion, a
 * deletion, or context alone) would draw an empty half beside its code. The diff pane can
 * afford that for a whole file the reader scrolls; a figure set into prose cannot. */
export function sliceDiffStyle(
  preference: DiffStyle,
  slice: Pick<DiffSlice, "changed">,
): DiffStyle {
  return slice.changed.deletions > 0 && slice.changed.additions > 0 ? preference : "unified";
}

/** How many rows a slice draws in the layout it will be drawn in. */
export function sliceRows(slice: Pick<DiffSlice, "rows">, style: DiffStyle): number {
  return style === "split" ? slice.rows.split : slice.rows.unified;
}

// ── Excerpts: lines read at the head ───────────────────────────────────────────────────────
//
// A `<Code at='path:20-34' />`, and a reference to a file the diff does not carry, show lines
// that are *not* a change: the file as it stands at the review's head (`shared/head-file.ts`).
// They are drawn by the same `FileDiff` as a slice, as a hunk of context and nothing else —
// the rule a slice follows (synthesised patch text, parsed; never edited metadata) for one more
// reason: Pierre's `File` numbers from 1 and has no first-line option, and an excerpt from line
// 20 that the gutter calls line 1 would be a figure that lies about where it is from. A
// context-only hunk carries its own numbers on both sides, and a unified `FileDiff` draws one
// gutter of them with no `+` or `-` anywhere.

/** An excerpt ready to draw: the parsed file under its own cache key, and its row count — one
 * row per line, since context is one row in either layout. */
export type HeadExcerpt = { fileDiff: FileDiffMetadata; rows: number };

/** The patch text of lines `span` of a file whose text at the head is `text`, all context —
 * or null when the span starts past its last line. A span that runs past the end is cut to it:
 * the gate refuses one (`HeadMiss` `beyond`), and an artifact nobody gated still shows what is
 * there. `fileLines` is the gate's count, so the two agree on where the file ends. */
export function excerptPatch(path: string, text: string, span: ReferenceSpan): string | null {
  const lines = fileLines(text);
  const end = Math.min(span.endLine, lines.length);
  if (span.startLine > end) {
    return null;
  }
  // The file's last line without its newline is said the way git says it, or the parse would
  // take the next line of the patch as part of it.
  const unterminated = end === lines.length && !text.endsWith("\n");
  return contextPatch(path, span.startLine, lines.slice(span.startLine - 1, end), unterminated);
}

/** Lines as one hunk of context, numbered from `startLine` on both sides — what an excerpt and a
 * side-by-side column are drawn from. `unterminated` says the last line had no newline. */
function contextPatch(
  path: string,
  startLine: number,
  lines: readonly string[],
  unterminated: boolean,
): string {
  const count = lines.length;
  return [
    `diff --git a/${path} b/${path}\n`,
    `--- a/${path}\n`,
    `+++ b/${path}\n`,
    `@@ -${startLine},${count} +${startLine},${count} @@\n`,
    lines.map((line) => ` ${line}\n`).join(""),
    unterminated ? "\\ No newline at end of file\n" : "",
  ].join("");
}

/** The prefix an excerpt's patch is parsed under: who read it (the repository and the ref) and
 * what it read (the path, the text's hash), plus the span. The text is in the key because a
 * head named by a branch moves: the same path at the same ref can read differently tomorrow,
 * and the highlight cache must not serve yesterday's colours on today's lines. */
export function excerptCacheKey(
  source: { repoPath: string; ref: string },
  path: string,
  text: string,
  span: ReferenceSpan,
): string {
  return `head:${source.repoPath}:${source.ref}:${path}:${text.length}:${fnv1a(text).toString(36)}~excerpt:${span.startLine}-${span.endLine}`;
}

/** Lines of a file at the head as a drawable excerpt, or null when there are none to draw. */
export function headExcerpt(
  source: { repoPath: string; ref: string },
  path: string,
  text: string,
  span: ReferenceSpan,
): HeadExcerpt | null {
  const patch = excerptPatch(path, text, span);
  if (patch === null) {
    return null;
  }
  const parsed = parsePatch(patch, excerptCacheKey(source, path, text, span))[0];
  return parsed === undefined
    ? null
    : {
        fileDiff: parsed.fileDiff,
        rows: Math.min(span.endLine, fileLines(text).length) - span.startLine + 1,
      };
}

// ── Comparisons: two ranges, diffed against each other ─────────────────────────────────────
//
// A `<Compare left='…' right='…' />` draws two ranges as a diff of one against the other: a
// function the change moved (its deletions in one file, its additions in another), or new code
// beside the existing code it imitates. No git diff holds that pair — git diffs each file
// against itself — so the patch is *computed* here, from the two ranges' lines, and then goes
// the way every figure goes: patch text, parsed (`parsePatch`), drawn by `FileDiff`. Never a
// `FileDiffMetadata` built by hand, and not Pierre's `parseDiffFromFile` either: that numbers
// both sides from line 1, and a comparison of lines 120-140 against lines 4-24 whose gutters say
// 1-21 twice is a figure that lies about where both halves are from. The `@@` header written
// here carries each side's real first line, so each gutter counts in its own file.
//
// One hunk, all of both ranges: every line of each side is in the patch, context included —
// the reader asked to see these two ranges, not the changes between them with the rest folded.

/** One side of a comparison: where its lines are from, and the lines, without terminators. */
export type CompareSide = { path: string; startLine: number; lines: readonly string[] };

/** A comparison's patch text and the facts the view needs without the parse — the same facts a
 * slice carries (`SlicePatch`), for the same reasons. */
export type ComparePatch = SlicePatch;

/** A comparison ready to draw. */
export type CompareFigure = DiffSlice;

/** Past this many edits the line diff gives up and the two sides are drawn as one block of
 * deletions beside one block of additions — which is what two ranges that far apart are. The
 * cap is what keeps a hostile or careless artifact (two unrelated thousand-line ranges) from
 * spending the render thread on Myers' worst case. */
const MAX_COMPARE_EDITS = 1000;

/** One run of the line diff: lines both sides share, or a change (the left's lines out, the
 * right's in). A change gathers every removal and addition between two shared runs, so its
 * deletions are written before its additions whatever order the diff reported them in — the
 * order a patch is read in, and the pairing Pierre draws split rows by. */
type CompareRun =
  | { kind: "same"; lines: string[] }
  | { kind: "change"; deletions: string[]; additions: string[] };

function compareRuns(left: readonly string[], right: readonly string[]): CompareRun[] {
  const changes = diffArrays([...left], [...right], { maxEditLength: MAX_COMPARE_EDITS }) ?? [
    { value: [...left], removed: true, added: false, count: left.length },
    { value: [...right], removed: false, added: true, count: right.length },
  ];
  const runs: CompareRun[] = [];
  for (const change of changes) {
    if (!change.added && !change.removed) {
      runs.push({ kind: "same", lines: change.value });
      continue;
    }
    let run = runs.at(-1);
    if (run === undefined || run.kind !== "change") {
      run = { kind: "change", deletions: [], additions: [] };
      runs.push(run);
    }
    (change.removed ? run.deletions : run.additions).push(...change.value);
  }
  return runs;
}

/** The patch text of `left` diffed against `right`, as one hunk carrying both ranges whole.
 * Null when both are empty — there is nothing to draw, and a hunk of no lines is not a patch.
 * The file header names each side by its own path: when the two differ it reads as a rename,
 * which is what a moved function is, and the figure draws no header anyway. */
export function comparePatch(left: CompareSide, right: CompareSide): ComparePatch | null {
  if (left.lines.length === 0 && right.lines.length === 0) {
    return null;
  }
  const body: string[] = [];
  const changed = { deletions: 0, additions: 0 };
  let unified = 0;
  let split = 0;
  for (const run of compareRuns(left.lines, right.lines)) {
    if (run.kind === "same") {
      body.push(...run.lines.map((line) => ` ${line}\n`));
      unified += run.lines.length;
      split += run.lines.length;
    } else {
      body.push(
        ...run.deletions.map((line) => `-${line}\n`),
        ...run.additions.map((line) => `+${line}\n`),
      );
      changed.deletions += run.deletions.length;
      changed.additions += run.additions.length;
      unified += run.deletions.length + run.additions.length;
      split += Math.max(run.deletions.length, run.additions.length);
    }
  }
  const side = ({ startLine, lines }: CompareSide): string =>
    lines.length === 0 ? `${Math.max(0, startLine - 1)},0` : `${startLine},${lines.length}`;
  const text = [
    `diff --git a/${left.path} b/${right.path}\n`,
    `--- a/${left.path}\n`,
    `+++ b/${right.path}\n`,
    `@@ -${side(left)} +${side(right)} @@\n`,
    ...body,
  ].join("");
  return { text, rows: { unified, split }, changed };
}

/** The prefix a comparison's patch is parsed under: both places and a hash of both texts. The
 * texts are in it for the reason an excerpt's is (`excerptCacheKey`) — a side read at a branch
 * head can read differently tomorrow, and the highlight cache must not serve yesterday's rows. */
export function compareCacheKey(left: CompareSide, right: CompareSide): string {
  const place = (side: CompareSide): string =>
    `${side.path}:${side.startLine}+${side.lines.length}`;
  const hash = fnv1a(`${left.lines.join("\n")}\u0000${right.lines.join("\n")}`).toString(36);
  return `compare:${place(left)}~${place(right)}:${hash}`;
}

/** Two ranges as a drawable comparison, or null when there is nothing to draw. */
export function compareFigure(left: CompareSide, right: CompareSide): CompareFigure | null {
  const patch = comparePatch(left, right);
  if (patch === null) {
    return null;
  }
  const parsed = parsePatch(patch.text, compareCacheKey(left, right))[0];
  return parsed === undefined
    ? null
    : { fileDiff: parsed.fileDiff, rows: patch.rows, changed: patch.changed };
}

// ── Side by side: two ranges, uncoloured ───────────────────────────────────────────────────
//
// A `<Compare mode='side'>` draws the same two ranges in two columns with no diff between them —
// for a mapping or a rewrite into another shape, and for prose, where a line diff of two texts
// that share no line is all red beside all green. Each column is the excerpt's figure (a hunk of
// context, numbered where its lines are from) for the excerpt's reason: Pierre's `File` numbers
// from 1. Context draws no `+`, no `-` and no tint, which is the "uncoloured" the mode promises,
// while the highlighter still colours the code itself.

/** The two columns of a side-by-side comparison, ready to draw, and the rows the taller one
 * draws — the height the figure reserves (a floor: wrapped lines draw taller). */
export type CompareColumns = { left: HeadExcerpt; right: HeadExcerpt; rows: number };

/** One side as a column, under its own cache key, or null when it has no lines. */
function compareColumn(side: CompareSide, key: string): HeadExcerpt | null {
  if (side.lines.length === 0) {
    return null;
  }
  const parsed = parsePatch(contextPatch(side.path, side.startLine, side.lines, false), key)[0];
  return parsed === undefined ? null : { fileDiff: parsed.fileDiff, rows: side.lines.length };
}

/** Two ranges as two drawable columns, or null when either has no lines to draw. Keyed off the
 * comparison's own key (both places, both texts) plus the column, so a side drawn in a diff
 * figure and in a column never share a cache entry. */
export function compareColumns(left: CompareSide, right: CompareSide): CompareColumns | null {
  const key = compareCacheKey(left, right);
  const leftColumn = compareColumn(left, `${key}~side:left`);
  const rightColumn = compareColumn(right, `${key}~side:right`);
  return leftColumn === null || rightColumn === null
    ? null
    : {
        left: leftColumn,
        right: rightColumn,
        rows: Math.max(leftColumn.rows, rightColumn.rows),
      };
}

// ── Focus: lines inside a figure, emphasised ───────────────────────────────────────────────
//
// A `<Diff focus='18-19'>` or `<Code focus='27'>` asks for some of the figure's lines to stand
// out. Drawn as `@pierre/diffs`' own line selection — the `selectedLines` a `FileDiff` takes, the
// highlight the diff pane draws a gutter drag with — so a focused line looks like a line the
// reader selected in the pane, and no second emphasis enters the app's vocabulary. Read-only:
// the figure enables no selection of its own, so the reader cannot move it.
//
// Pierre throws inside its render when a selection names a row it is not drawing ("No valid
// rowRange"), so the selection is handed over only when both ends are lines the figure holds on
// that side. The catalog refuses a focus outside `at`, and a slice holds every line of its range
// on the range's side, so for a gated artifact this always holds; the check is for one nobody
// gated, or an excerpt the head's file has since cut short, which then draws unemphasised.

/** The selection a figure's `focus` draws as, or null when it has none or an end of it is not a
 * line the figure holds on `side`. */
export function focusSelection(
  fileDiff: FileDiffMetadata,
  side: ReviewSide,
  focus: LineSpan | undefined,
): SelectedLineRange | null {
  if (focus === undefined) {
    return null;
  }
  let start = false;
  let end = false;
  walkFileLines(fileDiff, (line) => {
    if (line.side === side) {
      start ||= line.lineNumber === focus.startLine;
      end ||= line.lineNumber === focus.endLine;
    }
    return !(start && end);
  });
  return start && end ? { start: focus.startLine, end: focus.endLine, side } : null;
}

/** The text of a span's lines as the diff carries them — the span's side of the one hunk that
 * covers it (the gate's `hunk` rule), without terminators. Null when no single hunk covers it.
 * What a `<Compare>` side inside the diff is drawn from, so a frozen review, which has its patch
 * and no repository, draws it all the same. */
export function hunkLines(file: PatchFile, span: ReferenceSpan): string[] | null {
  const { fileDiff } = file;
  const hunk = coveringHunk(fileDiff, span);
  if (hunk === undefined) {
    return null;
  }
  const source = span.side === "additions" ? fileDiff.additionLines : fileDiff.deletionLines;
  const lines: string[] = [];
  walkFileLines({ ...fileDiff, hunks: [hunk] }, (line) => {
    if (
      line.side === span.side &&
      line.lineNumber >= span.startLine &&
      line.lineNumber <= span.endLine
    ) {
      lines.push((source[line.index] ?? "").replace(/\n$/u, ""));
    }
  });
  return lines;
}
