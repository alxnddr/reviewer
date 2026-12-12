import { describe, expect, it } from "vitest";
import { inkOn, mixColors } from "./palette";

// The colour arithmetic diagrams are themed with. `plainColor`'s refusals are pinned beside the
// mermaid config they protect (`lib/mermaid.test.ts`).

describe("mixColors / inkOn", () => {
  it("mixes two plain colours channel by channel", () => {
    expect(mixColors("#000000", "#ffffff", 0.5)).toBe("#808080");
    expect(mixColors("#ffffff", "#0969da", 0)).toBe("#ffffff");
    expect(mixColors("#ffffff", "#0969da", 1)).toBe("#0969da");
  });

  it("picks the ink that reads better on a fill", () => {
    expect(inkOn("#ffff00", "#ffffff", "#000000")).toBe("#000000");
    expect(inkOn("#000080", "#ffffff", "#000000")).toBe("#ffffff");
  });
});
