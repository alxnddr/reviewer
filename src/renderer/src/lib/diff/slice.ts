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

type SlicePatch = {
  text: string;
  rows: { unified: number; split: number };
  changed: { deletions: number; additions: number };
};

export type DiffSlice = Omit<SlicePatch, "text"> & { fileDiff: FileDiffMetadata };

type Block = { kind: "context" | "change"; deletions: WalkedLine[]; additions: WalkedLine[] };

function blocksOf(file: FileDiffMetadata, hunk: Hunk): Block[] {
  const blocks: Block[] = [];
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

type Row =
  | { kind: "context"; deletion: WalkedLine; addition: WalkedLine }
  | { kind: "change"; line: WalkedLine };

type Selection = { rows: Row[]; split: number; after: Record<ReviewSide, number> };

type BlockRows = { rows: Row[]; split: number };

type BlockContext = {
  own: ReviewSide;
  span: ReferenceSpan;
  inRange: (line: WalkedLine) => boolean;
  atStart: Record<ReviewSide, number>;
};

function contextRows(block: Block, { own, inRange }: BlockContext): BlockRows {
  const rows: Row[] = [];
  for (const [offset, deletion] of block.deletions.entries()) {
    const addition = block.additions[offset];
    const ownCopy = own === "additions" ? addition : deletion;
    if (addition !== undefined && ownCopy !== undefined && inRange(ownCopy)) {
      rows.push({ kind: "context", deletion, addition });
    }
  }
  return { rows, split: rows.length };
}

function changeRows(block: Block, { own, span, inRange, atStart }: BlockContext): BlockRows {
  const ownIn = block[own].filter(inRange);
  const sitsInside =
    block[own].length === 0 && atStart[own] - 1 >= span.startLine && atStart[own] <= span.endLine;
  if (ownIn.length === 0 && !sitsInside) {
    return { rows: [], split: 0 };
  }
  const otherRows = sitsInside ? block[other(own)] : facingRows(block, own, inRange);
  const deletions = own === "deletions" ? ownIn : otherRows;
  const additions = own === "additions" ? ownIn : otherRows;
  return {
    rows: [...deletions, ...additions].map((line): Row => ({ kind: "change", line })),
    split: Math.max(deletions.length, additions.length),
  };
}

function selectRows(hunk: Hunk, blocks: readonly Block[], span: ReferenceSpan): Selection {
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
    const context: BlockContext = { own: span.side, span, inRange, atStart: { ...cursor } };
    const picked =
      block.kind === "context" ? contextRows(block, context) : changeRows(block, context);
    if (after === null && picked.rows.length > 0) {
      after = { deletions: cursor.deletions - 1, additions: cursor.additions - 1 };
    }
    rows.push(...picked.rows);
    split += picked.split;
    cursor.deletions += block.deletions.length;
    cursor.additions += block.additions.length;
  }
  return {
    rows,
    split,
    after: after ?? { deletions: hunk.deletionStart - 1, additions: hunk.additionStart - 1 },
  };
}

// Say the missing final newline as git does, or the parse reads the next patch line into it.
function patchLine(marker: string, text: string | undefined): string {
  const value = text ?? "";
  return value.endsWith("\n")
    ? `${marker}${value}`
    : `${marker}${value}\n\\ No newline at end of file\n`;
}

function patchHeader(oldPath: string, newPath: string): string {
  return `diff --git a/${oldPath} b/${newPath}\n--- a/${oldPath}\n+++ b/${newPath}\n`;
}

function parsedFileDiff(text: string, cacheKey: string): FileDiffMetadata | null {
  return parsePatch(text, cacheKey)[0]?.fileDiff ?? null;
}

function headerRange(numbers: readonly number[], emptyAfter: number): string {
  const first = numbers[0];
  return first === undefined ? `${Math.max(0, emptyAfter)},0` : `${first},${numbers.length}`;
}

function coveringHunk(file: FileDiffMetadata, span: ReferenceSpan): Hunk | undefined {
  const anchor = { file: "", ...span };
  return file.hunks.find((hunk) => hunksCoverRange([hunk], anchor));
}

// Slices are synthesised patch text run through parsePatch, never hand-edited FileDiffMetadata.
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
  const text = [patchHeader(file.path, file.path), `${header}\n`, ...body].join("");
  return { text, rows: { unified: rows.length, split }, changed };
}

export function sliceCacheKey(file: PatchFile, span: ReferenceSpan): string {
  const source = file.fileDiff.cacheKey ?? file.path;
  return `${source}~slice:${span.side}:${span.startLine}-${span.endLine}`;
}

export function diffSlice(file: PatchFile, span: ReferenceSpan): DiffSlice | null {
  const patch = slicePatch(file, span);
  if (patch === null) {
    return null;
  }
  const fileDiff = parsedFileDiff(patch.text, sliceCacheKey(file, span));
  return fileDiff === null ? null : { fileDiff, rows: patch.rows, changed: patch.changed };
}

export function sliceDiffStyle(
  preference: DiffStyle,
  slice: Pick<DiffSlice, "changed">,
): DiffStyle {
  return slice.changed.deletions > 0 && slice.changed.additions > 0 ? preference : "unified";
}

export function sliceRows(slice: Pick<DiffSlice, "rows">, style: DiffStyle): number {
  return style === "split" ? slice.rows.split : slice.rows.unified;
}

export type HeadExcerpt = { fileDiff: FileDiffMetadata; rows: number };

export function excerptPatch(path: string, text: string, span: ReferenceSpan): string | null {
  const lines = fileLines(text);
  const end = Math.min(span.endLine, lines.length);
  if (span.startLine > end) {
    return null;
  }
  const unterminated = end === lines.length && !text.endsWith("\n");
  return contextPatch(path, span.startLine, lines.slice(span.startLine - 1, end), unterminated);
}

// Context-only hunk: Pierre's File numbers from 1 and has no first-line option.
function contextPatch(
  path: string,
  startLine: number,
  lines: readonly string[],
  unterminated: boolean,
): string {
  const count = lines.length;
  return [
    patchHeader(path, path),
    `@@ -${startLine},${count} +${startLine},${count} @@\n`,
    lines.map((line) => ` ${line}\n`).join(""),
    unterminated ? "\\ No newline at end of file\n" : "",
  ].join("");
}

export function excerptCacheKey(
  source: { repoPath: string; ref: string },
  path: string,
  text: string,
  span: ReferenceSpan,
): string {
  return `head:${source.repoPath}:${source.ref}:${path}:${text.length}:${fnv1a(text).toString(36)}~excerpt:${span.startLine}-${span.endLine}`;
}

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
  const fileDiff = parsedFileDiff(patch, excerptCacheKey(source, path, text, span));
  return fileDiff === null
    ? null
    : { fileDiff, rows: Math.min(span.endLine, fileLines(text).length) - span.startLine + 1 };
}

export type CompareSide = { path: string; startLine: number; lines: readonly string[] };

export type CompareFigure = DiffSlice;

// Caps Myers' worst case for two unrelated long ranges.
const MAX_COMPARE_EDITS = 1000;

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

// Not parseDiffFromFile: it numbers both sides from 1.
export function comparePatch(left: CompareSide, right: CompareSide): SlicePatch | null {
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
    patchHeader(left.path, right.path),
    `@@ -${side(left)} +${side(right)} @@\n`,
    ...body,
  ].join("");
  return { text, rows: { unified, split }, changed };
}

export function compareCacheKey(left: CompareSide, right: CompareSide): string {
  const place = (side: CompareSide): string =>
    `${side.path}:${side.startLine}+${side.lines.length}`;
  const hash = fnv1a(`${left.lines.join("\n")}\u0000${right.lines.join("\n")}`).toString(36);
  return `compare:${place(left)}~${place(right)}:${hash}`;
}

export function compareFigure(left: CompareSide, right: CompareSide): CompareFigure | null {
  const patch = comparePatch(left, right);
  if (patch === null) {
    return null;
  }
  const fileDiff = parsedFileDiff(patch.text, compareCacheKey(left, right));
  return fileDiff === null ? null : { fileDiff, rows: patch.rows, changed: patch.changed };
}

export type CompareColumns = { left: HeadExcerpt; right: HeadExcerpt; rows: number };

function compareColumn(side: CompareSide, key: string): HeadExcerpt | null {
  if (side.lines.length === 0) {
    return null;
  }
  const fileDiff = parsedFileDiff(contextPatch(side.path, side.startLine, side.lines, false), key);
  return fileDiff === null ? null : { fileDiff, rows: side.lines.length };
}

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

// Pierre throws ("No valid rowRange") when a selection names a row it does not draw.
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
