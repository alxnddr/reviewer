import { describe, expect, it } from "vitest";
import type { ReviewLayer } from "../../../shared/review";
import { chapterTarget } from "./chapter-link";

// Where a `<Chapter label>` goes: one layer, numbered as the rail numbers it, or nowhere.

const layers: ReviewLayer[] = [
  { id: "l1", label: "Contract", ranges: [] },
  { id: "l2", label: "Wire", ranges: [], parent: "l1" },
  { id: "l3", label: "Backoff", ranges: [] },
  { id: "l4", label: "Backoff", ranges: [], parent: "l3" },
];

describe("chapterTarget", () => {
  it("finds the one layer a label names, with its section number", () => {
    expect(chapterTarget(layers, "Wire")).toEqual({ layer: layers[1], ordinal: "1.1" });
    expect(chapterTarget(layers, "Contract")).toEqual({ layer: layers[0], ordinal: "1" });
  });

  it("links nothing for a label no layer carries, or two do — never a guess", () => {
    expect(chapterTarget(layers, "wire")).toBeNull();
    expect(chapterTarget(layers, "Backoff")).toBeNull();
    expect(chapterTarget([], "Wire")).toBeNull();
  });
});
