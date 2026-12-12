import { describe, expect, it } from "vitest";
import { layerBandProse } from "./layer-prose";

describe("layerBandProse", () => {
  it("reads a description as a document, tags and all", () => {
    expect(layerBandProse({ summary: "Deck.", description: "<Callout>\nx\n</Callout>" })).toEqual({
      text: "<Callout>\nx\n</Callout>",
      tier: "document",
    });
  });

  it("reads the summary fallback as a comment, because the gate never checks it for tags", () => {
    expect(layerBandProse({ summary: "Adds <kbd>K</kbd>" })).toEqual({
      text: "Adds <kbd>K</kbd>",
      tier: "comment",
    });
  });

  it("has nothing for a bare label", () => {
    expect(layerBandProse({})).toBeNull();
  });
});
