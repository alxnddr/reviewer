import { assertNever } from "../src/shared/assert";
import { rangeItemSpelling } from "../src/shared/markdown";
import type { AnchorSpan, ReviewSide } from "../src/shared/review";
import {
  isFullyCovered,
  type CoverageHeadline,
  type CoverageReport,
  type FileCoverage,
  type NonCoverableReason,
} from "../src/tools/review-coverage";

const MAX_ROLLUP_FILES = 10;

export function coverageSummaryLines(report: CoverageReport): string[] {
  const { coverableChangedLines, coveredChangedLines } = report.headline;
  const lines = [
    `coverage ${percent(coveredChangedLines, coverableChangedLines)} (${coveredChangedLines}/${coverableChangedLines} changed lines)`,
  ];

  for (const file of report.files.slice(0, MAX_ROLLUP_FILES)) {
    lines.push(`  ${describeFile(file)}`);
  }
  const hidden = report.files.length - MAX_ROLLUP_FILES;
  if (hidden > 0) {
    lines.push(`  … and ${hidden} more file(s) — \`--json\` lists every one`);
  }
  return lines;
}

export function uncoveredRanges(report: CoverageReport): string[] {
  return report.uncoveredSpans.map((span) => rangeItemSpelling(span));
}

function percent(covered: number, coverable: number): string {
  if (coverable === 0) {
    return "100%";
  }
  return `${Math.round((covered / coverable) * 100)}%`;
}

function describeFile(file: FileCoverage): string {
  if (file.status === "nonCoverable") {
    return `non-coverable  ${file.file} (${describeReason(file.reason)})`;
  }
  const counts = `${file.coveredChangedLines}/${file.coverableChangedLines}`;
  const status = file.status;
  switch (status) {
    case "covered":
      return `covered        ${file.file} (${counts})`;
    case "partiallyCovered":
      return `partial        ${file.file} (${counts})`;
    case "uncovered":
      return `uncovered      ${file.file} (${counts})`;
    default:
      return assertNever(status);
  }
}

export function describeReason(reason: NonCoverableReason): string {
  switch (reason) {
    case "binary":
      return "binary";
    case "pureRename":
      return "pure rename";
    case "noChangedLines":
      return "no changed lines";
    default:
      return assertNever(reason);
  }
}

const MAX_SPANS_PER_FILE = 4;

export function emitCoverageLines(report: CoverageReport): string[] {
  const { coverableChangedLines, coveredChangedLines } = report.headline;
  if (isFullyCovered(report)) {
    return [`layers cover every changed line (${coverableChangedLines})`];
  }
  const bySide = uncoveredBySide(report.uncoveredSpans);
  const lines = [
    `layers cover ${percent(coveredChangedLines, coverableChangedLines)} of changed lines — ${bySide.additions} added and ${bySide.deletions} removed line(s) are in no layer (shown as "Not covered by layers"):`,
  ];
  const gaps = filesWithGaps(report);
  for (const [file, spans] of gaps.slice(0, MAX_ROLLUP_FILES)) {
    lines.push(`  ${file}: ${describeSpans(spans)}`);
  }
  const hidden = gaps.length - MAX_ROLLUP_FILES;
  if (hidden > 0) {
    lines.push(
      `  … and ${hidden} more file(s) — \`rvw check <artifact> --coverage --json\` lists every span`,
    );
  }
  return lines;
}

export type EmitCoverageSummary = {
  readonly complete: boolean;
  readonly headline: CoverageHeadline;
  readonly uncovered: Record<ReviewSide, number>;
  readonly files: readonly string[];
};

export function emitCoverageSummary(report: CoverageReport): EmitCoverageSummary {
  return {
    complete: isFullyCovered(report),
    headline: report.headline,
    uncovered: uncoveredBySide(report.uncoveredSpans),
    files: filesWithGaps(report).map(([file]) => file),
  };
}

function uncoveredBySide(spans: readonly AnchorSpan[]): Record<ReviewSide, number> {
  const counts: Record<ReviewSide, number> = { additions: 0, deletions: 0 };
  for (const span of spans) {
    counts[span.side] += span.endLine - span.startLine + 1;
  }
  return counts;
}

function filesWithGaps(report: CoverageReport): [string, AnchorSpan[]][] {
  const byFile = new Map<string, AnchorSpan[]>();
  for (const span of report.uncoveredSpans) {
    const spans = byFile.get(span.file);
    if (spans === undefined) {
      byFile.set(span.file, [span]);
    } else {
      spans.push(span);
    }
  }
  return [...byFile.entries()];
}

function describeSpans(spans: readonly AnchorSpan[]): string {
  const shown = spans.slice(0, MAX_SPANS_PER_FILE);
  const sides = (["deletions", "additions"] as const).flatMap((side) => {
    const onSide = shown.filter((span) => span.side === side);
    if (onSide.length === 0) {
      return [];
    }
    const ranges = onSide.map((span) => spanText(span));
    return [`${side} ${ranges.join(", ")}`];
  });
  const hidden = spans.length - shown.length;
  return hidden > 0 ? `${sides.join("; ")} (+${hidden} more)` : sides.join("; ");
}

export function spanText(span: { readonly startLine: number; readonly endLine: number }): string {
  return span.startLine === span.endLine
    ? `${span.startLine}`
    : `${span.startLine}-${span.endLine}`;
}
