import { describe, expect, it } from "vitest";
import {
  importArtifact,
  pinReview,
  ReviewArtifact,
  type ReviewLayerDraft,
  type ReviewStamp,
} from "./review";
import { TWO_FILE_PATCH } from "./diff/fixtures";
import { parsePatch } from "./diff/patch";
import { NO_DISCARDS } from "./comment-discard";
import { buildDiffItems, type DiffItemsInput } from "./diff/comment-annotations";

const SOURCE = { repo: "/repo", base: "main", head: "feature" } as const;

const FOO_COMMENT: ReviewArtifact["comments"][number] = {
  file: "src/foo.ts",
  side: "additions",
  startLine: 11,
  endLine: 13,
  body: "why foo",
};
const BAR_COMMENT: ReviewArtifact["comments"][number] = {
  file: "src/bar.ts",
  side: "additions",
  startLine: 2,
  endLine: 2,
  body: "why bar",
};
const LAYERS: ReviewLayerDraft[] = [
  {
    label: "Rollup",
    summary: "parent",
    children: [
      {
        label: "Leaf",
        summary: "child",
        description: "Adds [bar](src/bar.ts).",
        ranges: [{ file: "src/bar.ts", side: "additions", startLine: 2, endLine: 2 }],
      },
    ],
  },
];

function stamp(): ReviewStamp {
  let n = 0;
  return { newId: () => `id-${(n += 1)}` };
}

const PLAIN: Omit<DiffItemsInput, "files" | "comments" | "frozen"> = {
  ui: { editing: null, draft: null },
  diffStyle: "unified",
  collapsedPaths: new Set(),
  discards: NO_DISCARDS,
  movedBlocks: [],
};

function annotationFor(
  items: ReturnType<typeof buildDiffItems>,
  file: string,
): { lineNumber: number; outdated: boolean } {
  const item = items.find((candidate) => candidate.id === file);
  const annotation = item?.annotations?.[0];
  if (annotation === undefined || annotation.metadata.kind !== "comment") {
    throw new Error(`no comment annotation for ${file}`);
  }
  return { lineNumber: annotation.lineNumber, outdated: annotation.metadata.outdated };
}

describe("an imported frozen artifact", () => {
  it("renders verbatim, every anchor placed by passthrough", () => {
    const artifact = ReviewArtifact.parse({
      ...SOURCE,
      patch: TWO_FILE_PATCH,
      comments: [FOO_COMMENT, BAR_COMMENT],
      layers: LAYERS,
    });
    const imported = { review: importArtifact(artifact, { leftOut: null, digest: null }, stamp()) };
    const pin = pinReview(imported.review, {
      kind: "repoMissing",
      failure: { code: "notARepo", path: imported.review.repo.path },
    });
    expect(pin.ok && pin.reviewDiff.kind).toBe("frozenPatch");

    const files = parsePatch(imported.review.patch ?? "", "exit-gate");
    const frozen = buildDiffItems({
      ...PLAIN,
      files,
      comments: imported.review.comments,
      frozen: true,
    });
    expect(annotationFor(frozen, "src/foo.ts")).toEqual({ lineNumber: 11, outdated: false });
    expect(annotationFor(frozen, "src/bar.ts")).toEqual({ lineNumber: 2, outdated: false });
  });
});
