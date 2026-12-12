import { describe, expect, it } from "vitest";
import { byNumberedName, classifyPath, numberedNames } from "./names";

// The grammar's edges a round trip does not reach: names no tool writes, and orders past the
// prefix width tools start at.

describe("classifyPath", () => {
  it("ignores what Finder and Compress add, and nothing else", () => {
    expect(classifyPath(".DS_Store")).toEqual({ kind: "ignored" });
    expect(classifyPath("layers/._010-a.md")).toEqual({ kind: "ignored" });
    expect(classifyPath("__MACOSX/review.md")).toEqual({ kind: "ignored" });
    expect(classifyPath("layers/../review.md")).toEqual({ kind: "unknown" });
  });

  it("reads a layer by its folders and stem, and an index as its folder's own file", () => {
    expect(classifyPath("layers/020-callers/index.md")).toEqual({
      kind: "layer",
      folders: ["020-callers"],
      stem: null,
    });
    expect(classifyPath("layers/020-callers/010-setup.md")).toEqual({
      kind: "layer",
      folders: ["020-callers"],
      stem: "010-setup",
    });
    expect(classifyPath("layers/index.md")).toEqual({ kind: "unknown" });
    expect(classifyPath("layers/010-a.evidence.md")).toEqual({ kind: "unknown" });
  });

  it("allows an index at the deepest level and refuses a layer beneath it from its name", () => {
    expect(classifyPath("layers/010-a/010-b/010-c/010-d/010-e/index.md").kind).toBe("layer");
    expect(classifyPath("layers/010-a/010-b/010-c/010-d/010-e/010-f.md")).toEqual({
      kind: "tooDeep",
      depth: 6,
    });
  });

  it("reads a finding's three files by part", () => {
    expect(classifyPath("findings/010-x.postable.md")).toEqual({
      kind: "finding",
      stem: "010-x",
      part: "postable",
    });
    expect(classifyPath("findings/sub/010-x.md")).toEqual({ kind: "unknown" });
  });
});

describe("byNumberedName", () => {
  it("orders prefixes as numbers, then whole names", () => {
    expect(
      ["1000-a.md", "0990-b.md", "990-a.md", "010-z", "010-z.md"].toSorted(byNumberedName),
    ).toEqual(["010-z", "010-z.md", "0990-b.md", "990-a.md", "1000-a.md"]);
  });
});

describe("numberedNames", () => {
  it("steps by ten, slugs the text, folds accents and numbers a repeated slug", () => {
    expect(
      numberedNames(["Résumé **parse**", "Résumé parse", "中文", "x".repeat(60)], "layer"),
    ).toEqual(["010-resume-parse", "020-resume-parse-2", "030-layer", `040-${"x".repeat(48)}`]);
  });
});
