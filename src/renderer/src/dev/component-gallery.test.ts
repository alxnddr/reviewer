import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { MULTI_STATUS_PATCH } from "../../../shared/diff/fixtures";
import { parsePatch } from "../../../shared/diff/patch";
import { TAG_NAMES } from "../../../shared/document-components";
import { DIAGRAM_LANGUAGES } from "../../../shared/diagrams";
import { parseArtifactBytes } from "../../../shared/review";
import { reviewFromFiles } from "../../../shared/review-files/read";
import { filesOfArtifact } from "../../../shared/review-files/write";
import { checkReladraw, drawReladraw } from "../../../shared/reladraw";
import { parseReviewArtifact, validatePlacement } from "../../../tools/review-validator";
import { reviewWarnings } from "../../../tools/review-warnings";
import type {
  ValidationDeps,
  ValidationProblem,
  ValidationWarning,
} from "../../../tools/review-problems";
import { INLINE_MAX_HEIGHT, inlineScale, svgSize } from "../lib/diagram-view";
import {
  GALLERY_CHAPTER,
  GALLERY_FALLBACKS,
  GALLERY_HEAD_PLACE,
  GALLERY_LONG_PLACES,
  GALLERY_PATCH,
  GALLERY_WIDE_MERMAID,
  GALLERY_WIDE_RELADRAW,
  galleryComments,
  galleryOverview,
} from "./component-gallery";

const OVERVIEW_COLUMN_PX = 768 - 2 * 24;

const overview = galleryOverview();

function paths(patch: string): string[] {
  return parsePatch(patch, "component-gallery").map((file) => file.path);
}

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

  it("carries a diagram of each engine wider than the column, which the fit has to shrink", async () => {
    expect(overview.body).toContain(`\`\`\`mermaid\n${GALLERY_WIDE_MERMAID}\n\`\`\``);
    expect(overview.body).toContain(`\`\`\`reladraw\n${GALLERY_WIDE_RELADRAW}\n\`\`\``);
    const drawing = drawReladraw(await import("reladraw"), GALLERY_WIDE_RELADRAW);
    if (!drawing.ok) {
      throw new Error(`the wide reladraw must draw: ${drawing.message}`);
    }
    const natural = svgSize(drawing.svg);
    expect(natural).not.toBeNull();
    if (natural !== null) {
      expect(inlineScale(natural, OVERVIEW_COLUMN_PX, INLINE_MAX_HEIGHT)).toBeLessThan(0.75);
    }
  });

  it("is gated against the patch the preview's gallery scene parses", () => {
    const preview = readFileSync(join(__dirname, "preview.ts"), "utf8");
    expect(preview).toContain('parsePatch(GALLERY_PATCH, "preview:overview-components")');
  });

  it("cuts from the shared fixture, with only the two deep files after it", () => {
    const { styled, component } = GALLERY_LONG_PLACES;
    expect(paths(GALLERY_PATCH)).toEqual([...paths(MULTI_STATUS_PATCH), styled, component]);
  });

  it("carries a titled <Diff> and a titled <Compare> over two deep files of one directory", () => {
    const { styled, component } = GALLERY_LONG_PLACES;
    expect(styled.slice(0, styled.lastIndexOf("/"))).toBe(
      component.slice(0, component.lastIndexOf("/")),
    );
    expect(overview.body).toContain(`<Diff at='${styled}:1-3' title='`);
    expect(overview.body).toContain(
      `<Compare left='${styled}:1-3' right='${component}:1-3' title='`,
    );
  });

  it("carries a titled <Code> of a file outside the diff, whose directory starts with a dot", () => {
    expect(paths(GALLERY_PATCH)).not.toContain(GALLERY_HEAD_PLACE);
    expect(GALLERY_HEAD_PLACE.startsWith(".")).toBe(true);
    expect(overview.body).toContain(`<Code at='${GALLERY_HEAD_PLACE}:1-3' title='`);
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
