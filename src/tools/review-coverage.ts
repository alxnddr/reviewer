import {
  walkLayerInputs,
  type AnchorSpan,
  type LineSpan,
  type ReviewAnchor,
  type ReviewLayerInput,
  type ReviewSide,
} from "../shared/review";
import {
  ANALYSIS_CACHE_KEY,
  parsePatch,
  type FileChangeStatus,
  type PatchFile,
} from "../shared/diff/patch";
import { hunkSpan, walkFileLines, walkHunkLines } from "../shared/diff/walk";
import { assertNever } from "../shared/assert";

export type NonCoverableReason = "binary" | "pureRename" | "noChangedLines";

export type FileCoverage =
  | { file: string; status: "nonCoverable"; reason: NonCoverableReason }
  | {
      file: string;
      status: "covered" | "partiallyCovered" | "uncovered";
      coverableChangedLines: number;
      coveredChangedLines: number;
    };

export type CoverageHeadline = {
  coverableChangedLines: number;
  coveredChangedLines: number;
};

export type CoverageReport = {
  headline: CoverageHeadline;
  files: FileCoverage[];
  uncoveredSpans: AnchorSpan[];
};

export type CoverageResult =
  | { ok: true; report: CoverageReport }
  | { ok: false; error: "missingPatch" };

const SIDES: readonly ReviewSide[] = ["deletions", "additions"];

export type ChangedLines = Record<ReviewSide, ReadonlySet<number>>;

type LayerExtent = { readonly ranges: readonly ReviewAnchor[] };

export function layerExtentsOf(layers: readonly ReviewLayerInput[]): LayerExtent[] {
  return walkLayerInputs(layers).map((entry) => entry.layer);
}

type FileRanges = Record<ReviewSide, LineSpan[]>;

export function coverageOfPatch(patch: string, layers: readonly LayerExtent[]): CoverageResult {
  const files = parsePatch(patch, ANALYSIS_CACHE_KEY);
  if (files.length === 0) {
    return { ok: false, error: "missingPatch" };
  }
  return { ok: true, report: coverageOfFiles(files, layers) };
}

export function coverageOfFiles(
  files: readonly PatchFile[],
  layers: readonly LayerExtent[],
): CoverageReport {
  const rangesByFile = groupRanges(layers);

  const fileCoverages: FileCoverage[] = [];
  const uncoveredSpans: AnchorSpan[] = [];
  let coverableTotal = 0;
  let coveredTotal = 0;

  for (const file of files) {
    const changed = changedLines(file);
    const reason = nonCoverableReason(file, changed);
    if (reason !== null) {
      fileCoverages.push({ file: file.path, status: "nonCoverable", reason });
      continue;
    }

    const ranges = rangesByFile.get(file.path) ?? emptyRanges();
    let coverable = 0;
    let covered = 0;

    for (const side of SIDES) {
      const uncoveredOnSide: number[] = [];
      for (const line of changed[side]) {
        coverable += 1;
        if (spansCover(ranges[side], line)) {
          covered += 1;
        } else {
          uncoveredOnSide.push(line);
        }
      }
      for (const span of contiguousSpans(uncoveredOnSide)) {
        uncoveredSpans.push({ file: file.path, side, ...span });
      }
    }

    coverableTotal += coverable;
    coveredTotal += covered;
    fileCoverages.push({
      file: file.path,
      status: fileStatus(coverable, covered),
      coverableChangedLines: coverable,
      coveredChangedLines: covered,
    });
  }

  return {
    headline: { coverableChangedLines: coverableTotal, coveredChangedLines: coveredTotal },
    files: fileCoverages,
    uncoveredSpans,
  };
}

type ChangedSpan = LineSpan & { side: ReviewSide };

type HunkExtent = LineSpan & { side: ReviewSide };

export type FileUniverse =
  | {
      file: string;
      status: FileChangeStatus;
      coverable: false;
      reason: NonCoverableReason;
      hunks: HunkExtent[];
    }
  | {
      file: string;
      status: FileChangeStatus;
      coverable: true;
      spans: ChangedSpan[];
      hunks: HunkExtent[];
    };

export function changedLineUniverse(patch: string): FileUniverse[] {
  return parsePatch(patch, ANALYSIS_CACHE_KEY).map((file) => fileUniverse(file));
}

function fileUniverse(file: PatchFile): FileUniverse {
  const changed = changedLines(file);
  const reason = nonCoverableReason(file, changed);
  const hunks = hunkExtents(file);
  if (reason !== null) {
    return { file: file.path, status: file.status, coverable: false, reason, hunks };
  }
  const spans: ChangedSpan[] = [];
  for (const side of SIDES) {
    for (const span of contiguousSpans([...changed[side]])) {
      spans.push({ side, ...span });
    }
  }
  return { file: file.path, status: file.status, coverable: true, spans, hunks };
}

export type HunkLine = {
  kind: "context" | "addition" | "deletion";
  old: number | null;
  new: number | null;
  text: string;
};

export type HunkLines = {
  deletions: LineSpan | null;
  additions: LineSpan | null;
  lines: HunkLine[];
};

type FileUniverseWithLines = FileUniverse & { hunkLines: HunkLines[] };

export function changedLineUniverseWithLines(patch: string): FileUniverseWithLines[] {
  return parsePatch(patch, ANALYSIS_CACHE_KEY).map((file) => ({
    ...fileUniverse(file),
    hunkLines: hunkLines(file),
  }));
}

export function hunkLines(file: PatchFile): HunkLines[] {
  const { additionLines, deletionLines } = file.fileDiff;
  return file.fileDiff.hunks.map((hunk) => {
    const lines: HunkLine[] = [];
    // walkHunkLines emits each context line twice, old side first; pair them in order.
    const pendingOld: number[] = [];
    walkHunkLines(hunk, (line) => {
      if (line.kind === "context") {
        if (line.side === "deletions") {
          pendingOld.push(line.lineNumber);
        } else {
          const text = lineText(additionLines[line.index]);
          lines.push({
            kind: "context",
            old: pendingOld.shift() ?? null,
            new: line.lineNumber,
            text,
          });
        }
      } else if (line.kind === "deletion") {
        const text = lineText(deletionLines[line.index]);
        lines.push({ kind: "deletion", old: line.lineNumber, new: null, text });
      } else if (line.kind === "addition") {
        const text = lineText(additionLines[line.index]);
        lines.push({ kind: "addition", old: null, new: line.lineNumber, text });
      } else {
        assertNever(line.kind);
      }
    });
    return {
      deletions: sideExtent(hunk, "deletions"),
      additions: sideExtent(hunk, "additions"),
      lines,
    };
  });
}

function sideExtent(
  hunk: PatchFile["fileDiff"]["hunks"][number],
  side: ReviewSide,
): LineSpan | null {
  const span = hunkSpan(hunk, side);
  return span.end >= span.start ? { startLine: span.start, endLine: span.end } : null;
}

function lineText(line: string | undefined): string {
  return (line ?? "").replace(/\r?\n$/u, "");
}

function hunkExtents(file: PatchFile): HunkExtent[] {
  const extents: HunkExtent[] = [];
  for (const side of SIDES) {
    for (const hunk of file.fileDiff.hunks) {
      const span = hunkSpan(hunk, side);
      if (span.end >= span.start) {
        extents.push({ side, startLine: span.start, endLine: span.end });
      }
    }
  }
  return extents;
}

export function isFullyCovered(report: CoverageReport): boolean {
  return report.headline.coveredChangedLines === report.headline.coverableChangedLines;
}

export function nonCoverableReason(
  file: PatchFile,
  changed: ChangedLines,
): NonCoverableReason | null {
  // isBinary first: a binary change parses as type "change".
  if (file.isBinary) {
    return "binary";
  }
  if (file.fileDiff.type === "rename-pure") {
    return "pureRename";
  }
  if (changed.additions.size === 0 && changed.deletions.size === 0) {
    return "noChangedLines";
  }
  return null;
}

export function changedLines(file: PatchFile): ChangedLines {
  const additions = new Set<number>();
  const deletions = new Set<number>();
  walkFileLines(file.fileDiff, (line) => {
    if (line.kind === "addition") {
      additions.add(line.lineNumber);
    } else if (line.kind === "deletion") {
      deletions.add(line.lineNumber);
    }
  });
  return { additions, deletions };
}

function groupRanges(layers: readonly LayerExtent[]): Map<string, FileRanges> {
  const byFile = new Map<string, FileRanges>();
  for (const layer of layers) {
    for (const range of layer.ranges) {
      let fileRanges = byFile.get(range.file);
      if (fileRanges === undefined) {
        fileRanges = emptyRanges();
        byFile.set(range.file, fileRanges);
      }
      fileRanges[range.side].push({ startLine: range.startLine, endLine: range.endLine });
    }
  }
  return byFile;
}

function emptyRanges(): FileRanges {
  return { deletions: [], additions: [] };
}

function spansCover(ranges: readonly LineSpan[], line: number): boolean {
  return ranges.some((range) => range.startLine <= line && line <= range.endLine);
}

function contiguousSpans(lines: readonly number[]): LineSpan[] {
  const sorted = [...lines].toSorted((a, b) => a - b);
  const spans: LineSpan[] = [];
  for (const line of sorted) {
    const last = spans.at(-1);
    if (last !== undefined && line === last.endLine + 1) {
      last.endLine = line;
    } else {
      spans.push({ startLine: line, endLine: line });
    }
  }
  return spans;
}

function fileStatus(
  coverable: number,
  covered: number,
): "covered" | "partiallyCovered" | "uncovered" {
  if (covered === coverable) {
    return "covered";
  }
  return covered === 0 ? "uncovered" : "partiallyCovered";
}
