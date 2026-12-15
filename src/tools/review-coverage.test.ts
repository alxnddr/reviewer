import { describe, expect, it, vi } from "vitest";
import type { ReviewAnchor, ReviewArtifact, ReviewLayerInput } from "../shared/review";
import { MULTI_STATUS_PATCH, ONE_HUNK_PATCH } from "../shared/diff/fixtures";
import { resolveAnchor } from "../shared/diff/anchor";
import { ANALYSIS_CACHE_KEY, parsePatch } from "../shared/diff/patch";
import {
  changedLineUniverse,
  changedLineUniverseWithLines,
  coverageOfPatch,
  isFullyCovered,
  layerExtentsOf,
  type CoverageResult,
} from "./review-coverage";

const BAR_HUNK = [
  "diff --git a/src/bar.ts b/src/bar.ts",
  "index 3333333..4444444 100644",
  "--- a/src/bar.ts",
  "+++ b/src/bar.ts",
  "@@ -4,1 +4,5 @@",
  " keep4",
  "+add5",
  "+add6",
  "+add7",
  "+add8",
];

function patch(...parts: (string | string[])[]): string {
  return parts.map((part) => (Array.isArray(part) ? `${part.join("\n")}\n` : part)).join("");
}

function artifact(embeddedPatch: string | undefined, layers: ReviewLayerInput[]): ReviewArtifact {
  return {
    repo: "/repo",
    base: "main",
    head: "feature",
    patch: embeddedPatch,
    comments: [],
    layers,
  };
}

function layer(
  label: string,
  ranges: ReviewAnchor[],
  children: ReviewLayerInput[] = [],
): ReviewLayerInput {
  return { label, summary: label, ranges, children };
}

function reportOf(result: CoverageResult) {
  if (!result.ok) {
    throw new Error(`expected a report, got error ${result.error}`);
  }
  return result.report;
}

function coverageForArtifact(review: ReviewArtifact): CoverageResult {
  return coverageOfPatch(review.patch ?? "", layerExtentsOf(review.layers));
}

describe("coverage over an artifact's diff", () => {
  it("counts a nested layer's ranges: a grouping parent covers what its children do", () => {
    const result = coverageForArtifact(
      artifact(patch(ONE_HUNK_PATCH), [
        {
          label: "Group",
          summary: "carries no ranges of its own",
          ranges: [],
          children: [
            layer("inner", [
              { file: "src/foo.ts", side: "additions", startLine: 11, endLine: 13 },
              { file: "src/foo.ts", side: "deletions", startLine: 11, endLine: 11 },
            ]),
          ],
        },
      ]),
    );

    expect(reportOf(result).headline).toEqual({
      coverableChangedLines: 4,
      coveredChangedLines: 4,
    });
  });

  it("reports 100% and no gaps when layers span every changed line, and stays complete", () => {
    const result = coverageForArtifact(
      artifact(patch(ONE_HUNK_PATCH), [
        layer("l1", [
          { file: "src/foo.ts", side: "additions", startLine: 11, endLine: 13 },
          { file: "src/foo.ts", side: "deletions", startLine: 11, endLine: 11 },
        ]),
      ]),
    );
    const report = reportOf(result);

    expect(report.headline).toEqual({ coverableChangedLines: 4, coveredChangedLines: 4 });
    expect(report.uncoveredSpans).toEqual([]);
    expect(report.files).toEqual([
      { file: "src/foo.ts", status: "covered", coverableChangedLines: 4, coveredChangedLines: 4 },
    ]);
    expect(isFullyCovered(report)).toBe(true);
  });

  it("scores a skim layer exactly as it scores any other", () => {
    const ranges: ReviewAnchor[] = [
      { file: "src/foo.ts", side: "additions", startLine: 11, endLine: 13 },
      { file: "src/foo.ts", side: "deletions", startLine: 11, endLine: 11 },
    ];
    const plain = coverageForArtifact(artifact(patch(ONE_HUNK_PATCH), [layer("l1", ranges)]));
    const skimmed = coverageForArtifact(
      artifact(patch(ONE_HUNK_PATCH), [{ ...layer("l1", ranges), skim: true }]),
    );
    expect(reportOf(skimmed)).toEqual(reportOf(plain));
    expect(isFullyCovered(reportOf(skimmed))).toBe(true);

    const gap = coverageForArtifact(
      artifact(patch(ONE_HUNK_PATCH), [{ ...layer("l1", []), skim: true }]),
    );
    expect(isFullyCovered(reportOf(gap))).toBe(false);
  });

  it("names the uncovered whole file and the partial hunk's exact contiguous spans", () => {
    const result = coverageForArtifact(
      patchedGapArtifact([
        layer("covers-foo", [
          { file: "src/foo.ts", side: "additions", startLine: 11, endLine: 13 },
        ]),
        layer("covers-foo-del", [
          { file: "src/foo.ts", side: "deletions", startLine: 11, endLine: 11 },
        ]),
        layer("partial-bar", [{ file: "src/bar.ts", side: "additions", startLine: 5, endLine: 6 }]),
      ]),
    );
    const report = reportOf(result);

    expect(report.headline).toEqual({ coverableChangedLines: 8, coveredChangedLines: 6 });
    expect(report.files).toEqual([
      { file: "src/foo.ts", status: "covered", coverableChangedLines: 4, coveredChangedLines: 4 },
      {
        file: "src/bar.ts",
        status: "partiallyCovered",
        coverableChangedLines: 4,
        coveredChangedLines: 2,
      },
    ]);
    expect(report.uncoveredSpans).toEqual([
      { file: "src/bar.ts", side: "additions", startLine: 7, endLine: 8 },
    ]);
    expect(isFullyCovered(report)).toBe(false);
  });

  it("marks a file touched by no layer range as uncovered with its whole-hunk span", () => {
    const result = coverageForArtifact(
      patchedGapArtifact([
        layer("covers-foo", [
          { file: "src/foo.ts", side: "additions", startLine: 11, endLine: 13 },
          { file: "src/foo.ts", side: "deletions", startLine: 11, endLine: 11 },
        ]),
      ]),
    );
    const report = reportOf(result);

    expect(report.files).toContainEqual({
      file: "src/bar.ts",
      status: "uncovered",
      coverableChangedLines: 4,
      coveredChangedLines: 0,
    });
    expect(report.uncoveredSpans).toEqual([
      { file: "src/bar.ts", side: "additions", startLine: 5, endLine: 8 },
    ]);
  });

  it("classifies a binary and a pure rename non-coverable, excluding both from the denominator", () => {
    const binary = [
      "diff --git a/logo.png b/logo.png",
      "index 1111111..2222222 100644",
      "Binary files a/logo.png and b/logo.png differ",
    ];
    const rename = [
      "diff --git a/old.ts b/new.ts",
      "similarity index 100%",
      "rename from old.ts",
      "rename to new.ts",
    ];
    const result = coverageForArtifact(
      artifact(patch(ONE_HUNK_PATCH, binary, rename), [
        layer("rollup", []),
        layer("covers-foo", [
          { file: "src/foo.ts", side: "additions", startLine: 11, endLine: 13 },
          { file: "src/foo.ts", side: "deletions", startLine: 11, endLine: 11 },
        ]),
      ]),
    );
    const report = reportOf(result);

    expect(report.headline).toEqual({ coverableChangedLines: 4, coveredChangedLines: 4 });
    expect(report.files).toContainEqual({
      file: "logo.png",
      status: "nonCoverable",
      reason: "binary",
    });
    expect(report.files).toContainEqual({
      file: "new.ts",
      status: "nonCoverable",
      reason: "pureRename",
    });
    expect(report.uncoveredSpans).toEqual([]);
    expect(isFullyCovered(report)).toBe(true);
  });

  it("counts additions and deletions independently — a range on the wrong side does not cover", () => {
    const result = coverageForArtifact(
      artifact(patch(ONE_HUNK_PATCH), [
        layer("wrong-side", [
          { file: "src/foo.ts", side: "deletions", startLine: 11, endLine: 13 },
        ]),
      ]),
    );
    const report = reportOf(result);

    expect(report.headline).toEqual({ coverableChangedLines: 4, coveredChangedLines: 1 });
    expect(report.uncoveredSpans).toEqual([
      { file: "src/foo.ts", side: "additions", startLine: 11, endLine: 13 },
    ]);
  });

  it("returns a typed missing-patch failure rather than a silent 100% on a patch-less artifact", () => {
    expect(coverageForArtifact(artifact(undefined, []))).toEqual({
      ok: false,
      error: "missingPatch",
    });
    expect(coverageForArtifact(artifact("", []))).toEqual({ ok: false, error: "missingPatch" });
  });

  it("refuses a non-empty patch that carries no diff, rather than reporting 0-of-0 covered", () => {
    for (const notADiff of ["   ", "\n\n", "this is not a diff at all"]) {
      expect(coverageForArtifact(artifact(notADiff, []))).toEqual({
        ok: false,
        error: "missingPatch",
      });
      expect(coverageOfPatch(notADiff, [])).toEqual({ ok: false, error: "missingPatch" });
    }
  });

  it("splits two uncovered runs separated by a covered line into two contiguous spans", () => {
    const report = reportOf(
      coverageForArtifact(
        patchedGapArtifact([
          layer("foo", [
            { file: "src/foo.ts", side: "additions", startLine: 11, endLine: 13 },
            { file: "src/foo.ts", side: "deletions", startLine: 11, endLine: 11 },
          ]),
          layer("bar", [{ file: "src/bar.ts", side: "additions", startLine: 6, endLine: 6 }]),
        ]),
      ),
    );
    expect(report.uncoveredSpans).toEqual([
      { file: "src/bar.ts", side: "additions", startLine: 5, endLine: 5 },
      { file: "src/bar.ts", side: "additions", startLine: 7, endLine: 8 },
    ]);
  });

  it("calls a mode-only change non-coverable, never `covered` — nothing covers it", () => {
    const modeOnly = ["diff --git a/run.sh b/run.sh", "old mode 100644", "new mode 100755"];
    const report = reportOf(coverageForArtifact(artifact(patch(ONE_HUNK_PATCH, modeOnly), [])));
    expect(report.files).toContainEqual({
      file: "run.sh",
      status: "nonCoverable",
      reason: "noChangedLines",
    });
    expect(report.uncoveredSpans.some((span) => span.file === "run.sh")).toBe(false);
  });

  it("does not call a diff of nothing but content-less files complete-with-coverage", () => {
    const modeOnly = ["diff --git a/run.sh b/run.sh", "old mode 100644", "new mode 100755"];
    const report = reportOf(coverageForArtifact(artifact(patch(modeOnly), [])));
    expect(report.headline).toEqual({ coverableChangedLines: 0, coveredChangedLines: 0 });
    expect(isFullyCovered(report)).toBe(true);
    expect(report.files).toEqual([
      { file: "run.sh", status: "nonCoverable", reason: "noChangedLines" },
    ]);
  });

  it("scores a binary the same whether or not a stray file break desyncs the parsed file count", () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const binary = [
      "diff --git a/logo.png b/logo.png",
      "index 1111111..2222222 100644",
      "Binary files a/logo.png and b/logo.png differ",
    ];
    const strayBreak = ["diff --gitignore rules moved too", "---"];
    const clean = reportOf(coverageOfPatch(patch(binary, ONE_HUNK_PATCH), []));
    const desynced = reportOf(coverageOfPatch(patch(strayBreak, binary, ONE_HUNK_PATCH), []));
    expect(clean.files).toContainEqual({
      file: "logo.png",
      status: "nonCoverable",
      reason: "binary",
    });
    expect(desynced.headline).toEqual(clean.headline);
    expect(desynced.files.filter((file) => file.file !== "")).toEqual(clean.files);
    errorSpy.mockRestore();
  });
});

describe("changedLineUniverse", () => {
  it("lists each coverable file's per-side contiguous changed spans, in deletions-then-additions order", () => {
    expect(changedLineUniverse(patch(ONE_HUNK_PATCH, BAR_HUNK))).toEqual([
      {
        file: "src/foo.ts",
        status: "modified",
        coverable: true,
        spans: [
          { side: "deletions", startLine: 11, endLine: 11 },
          { side: "additions", startLine: 11, endLine: 13 },
        ],
        hunks: [
          { side: "deletions", startLine: 8, endLine: 14 },
          { side: "additions", startLine: 8, endLine: 16 },
        ],
      },
      {
        file: "src/bar.ts",
        status: "modified",
        coverable: true,
        spans: [{ side: "additions", startLine: 5, endLine: 8 }],
        hunks: [
          { side: "deletions", startLine: 4, endLine: 4 },
          { side: "additions", startLine: 4, endLine: 8 },
        ],
      },
    ]);
  });

  it("lists hunk extents an anchor places anywhere inside, and nowhere past", () => {
    const files = parsePatch(patch(ONE_HUNK_PATCH, BAR_HUNK), ANALYSIS_CACHE_KEY);
    for (const entry of changedLineUniverse(patch(ONE_HUNK_PATCH, BAR_HUNK))) {
      const fileDiff = files.find((file) => file.path === entry.file)?.fileDiff ?? null;
      for (const hunk of entry.hunks) {
        const inside = { file: entry.file, ...hunk };
        const past = { ...inside, endLine: hunk.endLine + 1 };
        expect(resolveAnchor(inside, { kind: "derived", file: fileDiff }).status).toBe("placed");
        expect(resolveAnchor(past, { kind: "derived", file: fileDiff }).status).toBe("outdated");
      }
    }
  });

  it("lists a binary and a pure rename non-coverable, with no spans to anchor into", () => {
    const binary = [
      "diff --git a/logo.png b/logo.png",
      "index 1111111..2222222 100644",
      "Binary files a/logo.png and b/logo.png differ",
    ];
    const rename = [
      "diff --git a/old.ts b/new.ts",
      "similarity index 100%",
      "rename from old.ts",
      "rename to new.ts",
    ];
    expect(changedLineUniverse(patch(binary, rename))).toEqual([
      { file: "logo.png", status: "modified", coverable: false, reason: "binary", hunks: [] },
      { file: "new.ts", status: "renamed", coverable: false, reason: "pureRename", hunks: [] },
    ]);
  });

  it("is the same universe coverage scores: every span is uncovered when no layer touches it", () => {
    const source = patch(ONE_HUNK_PATCH, BAR_HUNK);
    const universeSpans = changedLineUniverse(source).flatMap((file) =>
      file.coverable ? file.spans.map((span) => ({ file: file.file, ...span })) : [],
    );
    expect(reportOf(coverageOfPatch(source, [])).uncoveredSpans).toEqual(universeSpans);
  });
});

function patchedGapArtifact(layers: ReviewLayerInput[]): ReviewArtifact {
  return artifact(patch(ONE_HUNK_PATCH, BAR_HUNK), layers);
}

describe("changedLineUniverseWithLines", () => {
  it("prints each hunk's lines in reading order, a context row carrying both numbers", () => {
    const [file] = changedLineUniverseWithLines(ONE_HUNK_PATCH);
    expect(file?.hunkLines).toEqual([
      {
        deletions: { startLine: 8, endLine: 14 },
        additions: { startLine: 8, endLine: 16 },
        lines: [
          { kind: "context", old: 8, new: 8, text: "ctx8" },
          { kind: "context", old: 9, new: 9, text: "ctx9" },
          { kind: "context", old: 10, new: 10, text: "ctx10" },
          { kind: "deletion", old: 11, new: null, text: "old11" },
          { kind: "addition", old: null, new: 11, text: "new11" },
          { kind: "addition", old: null, new: 12, text: "new12" },
          { kind: "addition", old: null, new: 13, text: "new13" },
          { kind: "context", old: 12, new: 14, text: "ctx12" },
          { kind: "context", old: 13, new: 15, text: "ctx13" },
          { kind: "context", old: 14, new: 16, text: "ctx14" },
        ],
      },
    ]);
  });

  it("is the default listing plus hunkLines, empty for a file with no hunks", () => {
    const withLines = changedLineUniverseWithLines(MULTI_STATUS_PATCH);
    expect(withLines.map(({ hunkLines: _lines, ...rest }) => rest)).toEqual(
      changedLineUniverse(MULTI_STATUS_PATCH),
    );
    expect(withLines.find((file) => file.file === "img.png")?.hunkLines).toEqual([]);
    expect(withLines.find((file) => file.file === "added.txt")?.hunkLines[0]?.deletions).toBeNull();
  });
});
