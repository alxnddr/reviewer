import { describe, expect, it } from "vitest";
import { ANALYSIS_CACHE_KEY, parsePatch } from "../shared/diff/patch";
import { MULTI_STATUS_PATCH, TWO_FILE_PATCH, TWO_HUNKS_PATCH } from "../shared/diff/fixtures";
import { coverageOfPatch, layerExtentsOf } from "./review-coverage";
import { emitReviewArtifact } from "./review-emit";
import { describeProblem, parseReviewArtifact } from "./review-validator";
import { expandWholeFileRanges } from "./whole-file-ranges";

// Whole-file ranges are draft sugar `rvw emit` compiles away (`whole-file-ranges.ts` says why
// that and not a persisted shape). The claims: the expansion is the file's hunks per side, it
// places and covers by construction, what cannot be expanded is a located problem, and every
// position the gate reports is the one the author wrote.

const TWO_HUNKS = parsePatch(TWO_HUNKS_PATCH, ANALYSIS_CACHE_KEY);
const MULTI = parsePatch(MULTI_STATUS_PATCH, ANALYSIS_CACHE_KEY);
const TWO_FILE = parsePatch(TWO_FILE_PATCH, ANALYSIS_CACHE_KEY);

function emit(layers: unknown, patch = TWO_HUNKS_PATCH): ReturnType<typeof emitReviewArtifact> {
  return emitReviewArtifact({
    repo: "/repo",
    base: "main",
    head: "feature",
    patch,
    layers,
    comments: [],
  });
}

describe("expandWholeFileRanges", () => {
  it("expands { file } into each hunk's extent per side, the note on the first only", () => {
    const expansion = expandWholeFileRanges(
      [{ label: "All", ranges: [{ file: "src/two-hunks.txt", note: "every change" }] }],
      TWO_HUNKS,
    );
    expect(expansion.problems).toEqual([]);
    expect(expansion.layers).toEqual([
      {
        label: "All",
        ranges: [
          {
            file: "src/two-hunks.txt",
            note: "every change",
            side: "deletions",
            startLine: 1,
            endLine: 6,
          },
          { file: "src/two-hunks.txt", side: "additions", startLine: 1, endLine: 6 },
          { file: "src/two-hunks.txt", side: "deletions", startLine: 27, endLine: 33 },
          { file: "src/two-hunks.txt", side: "additions", startLine: 27, endLine: 33 },
        ],
      },
    ]);
  });

  it("leaves line ranges, half-written ranges and non-outlines alone", () => {
    const line = { file: "src/two-hunks.txt", side: "additions", startLine: 3, endLine: 3 };
    const half = { file: "src/two-hunks.txt", side: "additions" };
    const expansion = expandWholeFileRanges([{ label: "L", ranges: [line, half] }], TWO_HUNKS);
    expect(expansion.layers).toEqual([{ label: "L", ranges: [line, half] }]);
    expect(expandWholeFileRanges("nope", TWO_HUNKS).layers).toBe("nope");
  });

  it("skips a side a hunk has no lines on — an added file expands to its additions alone", () => {
    const expansion = expandWholeFileRanges(
      [{ label: "A", ranges: [{ file: "added.txt" }] }],
      MULTI,
    );
    expect(expansion.layers).toEqual([
      { label: "A", ranges: [{ file: "added.txt", side: "additions", startLine: 1, endLine: 2 }] },
    ]);
  });

  it("skips a side holding only context — a modified file whose hunk only inserts expands to its additions", () => {
    // src/bar.ts: @@ -1,2 +1,3 @@ keep1 / +added2 / keep3. The old side has two context rows
    // and no change; a deletions range over them would carry the note and mark nothing changed.
    const expansion = expandWholeFileRanges(
      [{ label: "B", ranges: [{ file: "src/bar.ts", note: "the insert" }] }],
      TWO_FILE,
    );
    expect(expansion.layers).toEqual([
      {
        label: "B",
        ranges: [
          { file: "src/bar.ts", note: "the insert", side: "additions", startLine: 1, endLine: 3 },
        ],
      },
    ]);
  });

  it("expands inside nested children, locating by ordinal", () => {
    const expansion = expandWholeFileRanges(
      [{ label: "P", children: [{ label: "C", ranges: [{ file: "gone.txt" }] }] }],
      TWO_HUNKS,
    );
    expect(expansion.problems).toEqual([
      {
        kind: "wholeFileRange",
        layer: "1.1",
        range: 1,
        file: "gone.txt",
        miss: { why: "absent", renamedTo: null },
      },
    ]);
  });
});

describe("whole-file ranges through emitReviewArtifact", () => {
  it("writes the expanded form, which parses as a plain artifact and covers every changed line", () => {
    const result = emit([{ label: "All", ranges: [{ file: "src/two-hunks.txt" }] }]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // The bytes are the persisted schema an older app reads: no range without a side.
    const written = JSON.parse(result.bytes) as { layers: { ranges: { side?: string }[] }[] };
    expect(written.layers[0]?.ranges.every((range) => range.side !== undefined)).toBe(true);
    expect(parseReviewArtifact(result.bytes).ok).toBe(true);
    const coverage = coverageOfPatch(TWO_HUNKS_PATCH, layerExtentsOf(result.artifact.layers));
    if (!coverage.ok) throw new Error("expected a report");
    expect(coverage.report.uncoveredSpans).toEqual([]);
  });

  it("refuses a file not in the diff, naming the layer and the range as written, and nothing else", () => {
    const result = emit([{ label: "Only", ranges: [{ file: "gone.txt" }] }]);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    // One problem: the placeholder neither refuses on its own nor leaves the layer walking
    // no code.
    expect(result.problems).toEqual([
      {
        kind: "wholeFileRange",
        layer: "1",
        range: 1,
        file: "gone.txt",
        miss: { why: "absent", renamedTo: null },
      },
    ]);
    const [problem] = result.problems;
    expect(problem === undefined ? "" : describeProblem(problem)).toBe(
      "layer 1, range 1 names the whole of gone.txt, which is not in the diff — `rvw diff --json` lists the files that are",
    );
  });

  it("names the new path of a renamed file, and refuses a binary as having no lines", () => {
    const result = emit(
      [{ label: "R", ranges: [{ file: "oldname.txt" }, { file: "img.png" }] }],
      MULTI_STATUS_PATCH,
    );
    if (result.ok) throw new Error("expected a refusal");
    expect(result.problems).toEqual([
      expect.objectContaining({ range: 1, miss: { why: "absent", renamedTo: "newname.txt" } }),
      expect.objectContaining({ range: 2, file: "img.png", miss: { why: "noLines" } }),
    ]);
    expect(result.problems.map(describeProblem).join("\n")).toContain(
      "name it by its new path, newname.txt",
    );
  });

  it("reports a later range's problems at the position the author wrote, not the expanded one", () => {
    const result = emit([
      {
        label: "Mixed",
        ranges: [
          { file: "src/two-hunks.txt" },
          { file: "src/two-hunks.txt", side: "additions", startLine: 99, endLine: 99 },
          { file: "src/two-hunks.txt", side: "additions", startLine: 3, endLine: 2 },
        ],
      },
    ]);
    if (result.ok) throw new Error("expected a refusal");
    // The descending range is a schema problem located by path; the expanded array put it at
    // index 5, the author wrote it at index 2.
    expect(result.problems).toEqual([
      expect.objectContaining({
        kind: "schema",
        path: expect.stringMatching(/^layers\[0\]\.ranges\[2\]/u),
      }),
    ]);

    const placed = emit([
      {
        label: "Mixed",
        ranges: [
          { file: "src/two-hunks.txt" },
          { file: "src/two-hunks.txt", side: "additions", startLine: 99, endLine: 99 },
        ],
      },
    ]);
    if (placed.ok) throw new Error("expected a refusal");
    expect(placed.problems).toEqual([
      expect.objectContaining({ kind: "layerRangeOutdated", layer: "1", range: 2 }),
    ]);
  });
});
