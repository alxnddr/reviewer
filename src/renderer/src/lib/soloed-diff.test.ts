import { describe, expect, it, vi } from "vitest";
import type { ReviewLayer } from "../../../shared/review";
import { parsePatch, type PatchFile } from "../../../shared/diff/patch";

const counter = vi.hoisted(() => ({ walks: 0 }));

vi.mock("../../../tools/review-coverage", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../tools/review-coverage")>();
  return {
    ...actual,
    coverageOfFiles: (...args: Parameters<typeof actual.coverageOfFiles>) => {
      counter.walks += 1;
      return actual.coverageOfFiles(...args);
    },
  };
});

const { coverageSummary, effectiveLayers, UNCOVERED_LAYER_ID } = await import("./coverage");
const { findLayer, soloFiles } = await import("../../../shared/layers");
const { coverageFor, soloedDiff } = await import("./soloed-diff");

const PATCH = [
  "diff --git a/src/foo.ts b/src/foo.ts",
  "index 1111111..2222222 100644",
  "--- a/src/foo.ts",
  "+++ b/src/foo.ts",
  "@@ -10,3 +10,5 @@",
  " ctx10",
  "-old11",
  "+new11",
  "+new12",
  "+new13",
  " ctx14",
  "diff --git a/src/bar.ts b/src/bar.ts",
  "index 3333333..4444444 100644",
  "--- a/src/bar.ts",
  "+++ b/src/bar.ts",
  "@@ -1,1 +1,3 @@",
  " ctx1",
  "+new2",
  "+new3",
  "diff --git a/src/skipped.ts b/src/skipped.ts",
  "new file mode 100644",
  "index 0000000..5555555",
  "--- /dev/null",
  "+++ b/src/skipped.ts",
  "@@ -0,0 +1 @@",
  "+lonely",
  "",
].join("\n");

const FILES: PatchFile[] = parsePatch(PATCH, "test");

const FOO: ReviewLayer = {
  id: "foo",
  label: "foo",
  summary: "foo",
  ranges: [{ file: "src/foo.ts", side: "additions", startLine: 11, endLine: 13 }],
};
const BAR: ReviewLayer = {
  id: "bar",
  label: "bar",
  summary: "bar",
  ranges: [{ file: "src/bar.ts", side: "additions", startLine: 2, endLine: 3 }],
};
const LAYERS: ReviewLayer[] = [FOO, BAR];

function byHand(activeLayerId: string | null): {
  layers: ReviewLayer[];
  activeLayer: ReviewLayer | null;
  files: PatchFile[];
} {
  const layers = effectiveLayers(FILES, LAYERS);
  const activeLayer = findLayer(layers, activeLayerId);
  return { layers, activeLayer, files: soloFiles(FILES, activeLayer, layers) };
}

describe("soloedDiff", () => {
  it("matches the derivation it replaces, for every kind of active id", () => {
    for (const id of [null, "foo", UNCOVERED_LAYER_ID, "no-such-layer"]) {
      expect(soloedDiff(FILES, LAYERS, id)).toEqual(byHand(id));
    }
  });

  it("solos the inferred layer to exactly the files no layer walks", () => {
    const soloed = soloedDiff(FILES, LAYERS, UNCOVERED_LAYER_ID);
    expect(soloed.activeLayer?.id).toBe(UNCOVERED_LAYER_ID);
    expect(soloed.files.map((file) => file.path)).toEqual(["src/skipped.ts"]);
    expect(soloedDiff(FILES, LAYERS, "no-such-layer").files).toHaveLength(FILES.length);
  });

  it("walks the diff once per (files, layers) pair, however many solos are asked for", () => {
    const layers = [FOO];
    counter.walks = 0;
    soloedDiff(FILES, layers, null);
    expect(counter.walks).toBe(1);
    soloedDiff(FILES, layers, null);
    soloedDiff(FILES, layers, "foo");
    soloedDiff(FILES, layers, UNCOVERED_LAYER_ID);
    coverageFor(FILES, layers);
    expect(counter.walks).toBe(1);
  });

  it("re-derives when either input changes identity", () => {
    const layers = [BAR];
    counter.walks = 0;
    soloedDiff(FILES, layers, null);
    soloedDiff(FILES, [...layers], null);
    soloedDiff([...FILES], layers, null);
    expect(counter.walks).toBe(3);
  });

  it("holds one identity per (files, layers, activeLayerId), so consumers' memos hold", () => {
    const first = soloedDiff(FILES, LAYERS, "foo");
    const again = soloedDiff(FILES, LAYERS, "foo");
    expect(again).toBe(first);
    expect(again.files).toBe(first.files);
    expect(again.layers).toBe(first.layers);
    expect(soloedDiff(FILES, LAYERS, "bar").files).not.toBe(first.files);
    expect(soloedDiff(FILES, LAYERS, "bar").layers).toBe(first.layers);
  });
});

describe("coverageFor", () => {
  it("is `coverageSummary`, shared", () => {
    expect(coverageFor(FILES, LAYERS)).toEqual(coverageSummary(FILES, LAYERS));
    expect(soloedDiff(FILES, LAYERS, null).layers.at(-1)).toBe(
      coverageFor(FILES, LAYERS).uncoveredLayer,
    );
  });
});
