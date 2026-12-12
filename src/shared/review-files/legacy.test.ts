import { describe, expect, it } from "vitest";
import { layerOutline, MAX_LAYER_DEPTH } from "../layers";
import {
  flattenLayers,
  parseArtifactTolerantly,
  type ReviewArtifact,
  type ReviewLayerDraft,
} from "../review";
import { filesOfLegacyArtifact } from "./legacy";
import { reviewFromFiles } from "./read";
import { filesOfArtifact } from "./write";

// A legacy `.reviewer.json` the app opens today must still open once converted to a folder, and
// show the same outline. The outline is read the way the app reads it, `layerOutline` over the
// `importReview` flatten, on the JSON before and on the folder after.

const SHA = "0123456789abcdef0123456789abcdef01234567";

/** A layer named `label` with one range of its own and `children` under it. */
function layer(label: string, children: ReviewLayerDraft[] = []): ReviewLayerDraft {
  return {
    label,
    ranges: [{ file: `${label}.ts`, side: "additions", startLine: 1, endLine: 2 }],
    children,
  };
}

/** A chain of layers `l1` → `l<depth>`, each the only child of the one before. */
function chain(depth: number): ReviewLayerDraft {
  const [first, ...rest] = Array.from(
    { length: depth },
    (_, index) => `l${index + 1}`,
  ).toReversed();
  return rest.reduce((child, label) => layer(label, [child]), layer(first ?? "l1"));
}

function legacyJson(layers: ReviewLayerDraft[]): string {
  return JSON.stringify({
    repo: "/r",
    base: "main",
    head: "feature",
    reviewedHead: SHA,
    comments: [],
    layers,
  });
}

function legacyArtifact(json: string): ReviewArtifact {
  const read = parseArtifactTolerantly(json);
  if (!read.ok) {
    throw new Error(`the legacy JSON must read: ${JSON.stringify(read.issues)}`);
  }
  return read.artifact;
}

type OutlineRow = { label: string; depth: number; ordinal: string; parent: string | null };

/** The outline as the app draws it: each row's label, depth, section number and parent. */
function drawnOutline(artifact: ReviewArtifact): OutlineRow[] {
  let stamped = 0;
  const flat = flattenLayers(artifact.layers, { newId: () => String((stamped += 1)) });
  return layerOutline(flat).map((entry) => ({
    label: entry.layer.label,
    depth: entry.depth,
    ordinal: entry.ordinal,
    parent: entry.parent?.label ?? null,
  }));
}

describe("filesOfLegacyArtifact", () => {
  it("converts a JSON artifact nested past the cap and reads back the outline the app shows", () => {
    const deepest = MAX_LAYER_DEPTH + 2;
    const json = legacyArtifact(legacyJson([chain(deepest), layer("after")]));
    expect(reviewFromFiles(filesOfArtifact(json), "tolerant").ok).toBe(false);

    const read = reviewFromFiles(filesOfLegacyArtifact(json), "tolerant");
    if (!read.ok) {
      throw new Error(`the converted folder must read: ${JSON.stringify(read.problems)}`);
    }
    expect(drawnOutline(read.artifact)).toEqual(drawnOutline(json));
    expect(drawnOutline(read.artifact)).toEqual([
      { label: "l1", depth: 0, ordinal: "1", parent: null },
      { label: "l2", depth: 1, ordinal: "1.1", parent: "l1" },
      { label: "l3", depth: 2, ordinal: "1.1.1", parent: "l2" },
      { label: "l4", depth: 3, ordinal: "1.1.1.1", parent: "l3" },
      { label: "l5", depth: 4, ordinal: "1.1.1.1.1", parent: "l4" },
      { label: "l6", depth: 0, ordinal: "2", parent: null },
      { label: "l7", depth: 0, ordinal: "3", parent: null },
      { label: "after", depth: 0, ordinal: "4", parent: null },
    ]);
    expect(read.artifact.layers.map((each) => each.ranges[0]?.file)).toEqual([
      "l1.ts",
      "l6.ts",
      "l7.ts",
      "after.ts",
    ]);
  });

  it("writes an artifact within the cap exactly as filesOfArtifact does", () => {
    const json = legacyArtifact(legacyJson([chain(MAX_LAYER_DEPTH), layer("after")]));
    expect(filesOfLegacyArtifact(json)).toEqual(filesOfArtifact(json));
  });
});
