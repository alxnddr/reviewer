import type { ReviewLayer } from "../../../shared/review";
import { countLabel } from "../../../shared/plural";
import { coverageOfFiles, type CoverageReport } from "../../../tools/review-coverage";
import type { PatchFile } from "../../../shared/diff/patch";

export const UNCOVERED_LAYER_ID = "reviewer:uncovered";

export type CoverageSummary = {
  report: CoverageReport;
  coveredLines: number;
  coverableLines: number;
  linePct: number;
  coveredFiles: number;
  coverableFiles: number;
  uncoveredFiles: number;
  uncoveredLayer: ReviewLayer | null;
};

function percent(covered: number, coverable: number): number {
  return coverable === 0 ? 100 : Math.round((covered / coverable) * 100);
}

export function coverageSummary(
  files: readonly PatchFile[],
  layers: readonly ReviewLayer[],
): CoverageSummary {
  const report = coverageOfFiles(files, layers);
  const { coveredChangedLines, coverableChangedLines } = report.headline;

  let coveredFiles = 0;
  let coverableFiles = 0;
  for (const file of report.files) {
    if (file.status === "nonCoverable") {
      continue;
    }
    coverableFiles += 1;
    if (file.status === "covered") {
      coveredFiles += 1;
    }
  }

  const uncoveredLayer = uncoveredLayerFrom(report, layers);
  const uncoveredFiles =
    uncoveredLayer === null ? 0 : new Set(uncoveredLayer.ranges.map((r) => r.file)).size;

  return {
    report,
    coveredLines: coveredChangedLines,
    coverableLines: coverableChangedLines,
    linePct: percent(coveredChangedLines, coverableChangedLines),
    coveredFiles,
    coverableFiles,
    uncoveredFiles,
    uncoveredLayer,
  };
}

export function uncoveredLayerFrom(
  report: CoverageReport,
  layers: readonly ReviewLayer[],
): ReviewLayer | null {
  const walked = new Set(layers.flatMap((layer) => layer.ranges.map((range) => range.file)));
  const unwalked = report.files.filter(
    (file) => file.status !== "nonCoverable" && !walked.has(file.file),
  );
  if (unwalked.length === 0) {
    return null;
  }
  const wanted = new Set(unwalked.map((file) => file.file));
  const ranges = report.uncoveredSpans
    .filter((span) => wanted.has(span.file))
    .map((span) => ({
      file: span.file,
      side: span.side,
      startLine: span.startLine,
      endLine: span.endLine,
    }));
  return {
    id: UNCOVERED_LAYER_ID,
    label: "Not covered by layers",
    summary: `${countLabel(unwalked.length, "file")} that no layer covers.`,
    ranges,
  };
}

export function effectiveLayers(
  files: readonly PatchFile[],
  layers: readonly ReviewLayer[],
  summary?: CoverageSummary,
): ReviewLayer[] {
  const uncovered =
    summary === undefined
      ? uncoveredLayerFrom(coverageOfFiles(files, layers), layers)
      : summary.uncoveredLayer;
  return uncovered === null ? [...layers] : [...layers, uncovered];
}
