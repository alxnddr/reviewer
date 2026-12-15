import { describe, expect, it } from "vitest";
import { TAG_NAMES } from "../../../shared/document-components";
import { DIAGRAM_LANGUAGES } from "../../../shared/diagrams";
import { parseArtifactBytes } from "../../../shared/review";
import { reviewFromFiles } from "../../../shared/review-files/read";
import { filesOfArtifact } from "../../../shared/review-files/write";
import { checkReladraw } from "../../../shared/reladraw";
import { parseReviewArtifact, validatePlacement } from "../../../tools/review-validator";
import { reviewWarnings } from "../../../tools/review-warnings";
import type {
  ValidationDeps,
  ValidationProblem,
  ValidationWarning,
} from "../../../tools/review-problems";
import {
  GALLERY_CHAPTER,
  GALLERY_FALLBACKS,
  GALLERY_PATCH,
  galleryComments,
  galleryOverview,
} from "./component-gallery";

const overview = galleryOverview();

const GALLERY_ARTIFACT = JSON.stringify({
  repo: "/preview/fixture",
  base: "main",
  head: "feature",
  patch: GALLERY_PATCH,
  overview,
  comments: galleryComments(),
  layers: [
    {
      label: GALLERY_CHAPTER,
      ranges: [{ file: "greet.ts", side: "additions", startLine: 4, endLine: 6 }],
    },
  ],
});

async function gate(): Promise<{ problems: ValidationProblem[]; warnings: ValidationWarning[] }> {
  const parsed = parseReviewArtifact(JSON.parse(GALLERY_ARTIFACT));
  if (!parsed.ok) {
    throw new Error(`gallery artifact must parse: ${JSON.stringify(parsed.problems)}`);
  }
  const reladraw = await import("reladraw");
  const deps: ValidationDeps = {
    diagrams: { reladraw: (source) => checkReladraw(reladraw, source) },
    head: { rev: "preview", read: () => ({ kind: "text", lines: 40 }) },
  };
  return {
    problems: validatePlacement(parsed.artifact, GALLERY_PATCH, deps),
    warnings: reviewWarnings(parsed.artifact, deps),
  };
}

describe("the component gallery", () => {
  it("passes the gate but for its two deliberate fallbacks, with nothing to warn about", async () => {
    const { problems, warnings } = await gate();
    expect(
      problems.map((problem) => (problem.kind === "documentTag" ? problem.tag : problem.kind)),
    ).toEqual([...GALLERY_FALLBACKS]);
    expect(warnings).toEqual([]);
  });

  it("shows every tag in the catalog, and every diagram language", () => {
    for (const name of TAG_NAMES) {
      expect(overview.body).toContain(`<${name} `);
    }
    for (const language of DIAGRAM_LANGUAGES) {
      expect(overview.body).toContain(`\`\`\`${language}\n`);
    }
  });

  it("reads back from a review folder as the artifact it is, every tag and fence byte for byte", () => {
    const parsed = parseArtifactBytes(GALLERY_ARTIFACT);
    if (!parsed.ok) {
      throw new Error(`gallery artifact must parse: ${JSON.stringify(parsed.issues)}`);
    }
    const read = reviewFromFiles(filesOfArtifact(parsed.artifact), "strict");
    expect(read.ok && read.artifact).toEqual(parsed.artifact);
  });
});
