import type { ReviewArtifact } from "../shared/review";
import { describe, expect, it } from "vitest";
import { validArtifact } from "./fixtures";
import { parseReviewArtifact } from "./review-validator";
import { DIFF_SLICE_LINE_BUDGET, reviewWarnings } from "./review-warnings";
import { describeWarning } from "./review-problem-text";
import { OVERVIEW_WORD_BUDGET } from "./review-words";

describe("reviewWarnings", () => {
  function artifactWith(body: string): ReviewArtifact {
    const parsed = parseReviewArtifact(validArtifact({ overview: { title: "Tour", body } }));
    if (!parsed.ok) {
      throw new Error("fixture must parse");
    }
    return parsed.artifact;
  }

  it("says nothing about an overview inside its budget", () => {
    expect(reviewWarnings(artifactWith("A short overview."))).toEqual([]);
    expect(reviewWarnings({ ...artifactWith("x"), overview: undefined })).toEqual([]);
  });

  it("warns about an overview past its budget, counting prose and not code", () => {
    const prose = Array.from({ length: OVERVIEW_WORD_BUDGET + 5 }, () => "word").join(" ");
    expect(reviewWarnings(artifactWith(prose))).toEqual([
      { kind: "overviewLong", words: OVERVIEW_WORD_BUDGET + 5, budget: OVERVIEW_WORD_BUDGET },
    ]);
    const fence = "```\n" + Array.from({ length: 600 }, () => "code").join(" ") + "\n```";
    expect(reviewWarnings(artifactWith(`Two words.\n\n${fence}`))).toEqual([]);
    const [warning] = reviewWarnings(artifactWith(prose));
    expect(warning === undefined ? "" : describeWarning(warning)).toContain(
      `is ${OVERVIEW_WORD_BUDGET + 5} words`,
    );
  });

  it("warns about a <Diff> slice longer than a figure, located in its field", () => {
    const long = `<Diff at='src/foo.ts:1-${DIFF_SLICE_LINE_BUDGET + 1}' />`;
    const short = `<Diff at='src/foo.ts:1-${DIFF_SLICE_LINE_BUDGET}' />`;
    const parsed = parseReviewArtifact(
      validArtifact({
        overview: { title: "Tour", body: `Intro.\n\n${long}\n\n${short}` },
        layers: [
          {
            label: "Leaf",
            description: long,
            ranges: [{ file: "src/bar.ts", side: "additions", startLine: 2, endLine: 2 }],
          },
        ],
      }),
    );
    if (!parsed.ok) {
      throw new Error("fixture must parse");
    }
    const warnings = reviewWarnings(parsed.artifact);
    expect(warnings).toEqual([
      {
        kind: "sliceLong",
        tag: "Diff",
        site: { at: "overview" },
        line: 3,
        column: 1,
        lines: DIFF_SLICE_LINE_BUDGET + 1,
        budget: DIFF_SLICE_LINE_BUDGET,
      },
      expect.objectContaining({
        kind: "sliceLong",
        tag: "Diff",
        site: { at: "layer", layer: "1" },
      }),
    ]);
    const [warning] = warnings;
    expect(warning === undefined ? "" : describeWarning(warning)).toContain(
      `overview body 3:1 <Diff> shows ${DIFF_SLICE_LINE_BUDGET + 1} lines — past about ${DIFF_SLICE_LINE_BUDGET}`,
    );
  });

  it("does not warn about words in headings and tables, which are not counted", () => {
    const heading = `# ${Array.from({ length: OVERVIEW_WORD_BUDGET + 5 }, () => "h").join(" ")}`;
    const row = Array.from({ length: OVERVIEW_WORD_BUDGET + 5 }, () => "cell").join(" ");
    expect(reviewWarnings(artifactWith(`${heading}\n\n| a |\n|---|\n| ${row} |`))).toEqual([]);
  });
});
