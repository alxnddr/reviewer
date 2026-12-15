import { describe, expect, it } from "vitest";
import { MOVED_BLOCK_PATCH } from "../../../../shared/diff/fixtures";
import { ANALYSIS_CACHE_KEY, parsePatch } from "../../../../shared/diff/patch";
import { NO_FILES } from "../soloed-diff";
import { movedBlocksFor, NO_MOVED_BLOCKS } from "./moved-blocks";

describe("movedBlocksFor", () => {
  it("answers the same array for the same file list", () => {
    const files = parsePatch(MOVED_BLOCK_PATCH, ANALYSIS_CACHE_KEY);
    const first = movedBlocksFor(files);
    expect(movedBlocksFor(files)).toBe(first);
    expect(first).toHaveLength(1);
  });

  it("re-detects for a differently-identified list of the same patch", () => {
    const reloaded = parsePatch(MOVED_BLOCK_PATCH, ANALYSIS_CACHE_KEY);
    const again = parsePatch(MOVED_BLOCK_PATCH, ANALYSIS_CACHE_KEY);
    expect(movedBlocksFor(reloaded)).not.toBe(movedBlocksFor(again));
    expect(movedBlocksFor(reloaded)).toEqual(movedBlocksFor(again));
  });

  it("finds nothing in a diff with no files, and has a stable empty list for one", () => {
    expect(movedBlocksFor(NO_FILES)).toEqual([]);
    expect(NO_MOVED_BLOCKS).toEqual([]);
  });
});
