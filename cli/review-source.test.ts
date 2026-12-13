import { describe, expect, it } from "vitest";
import { sourceError } from "./review-source";

// The sentences a refused read is said in. Only the ones that depend on which form was read are
// here; the rest are one fixed sentence each.

describe("sourceError", () => {
  it("says a duplicate is in the zip for a zip, and two spellings in the folder for a folder", () => {
    const failure = { ok: false, code: "duplicateEntry", name: "findings" } as const;
    expect(sourceError("/r/x.reviewer.zip", failure).message).toBe(
      "cannot read /r/x.reviewer.zip: the entry findings is in the zip twice",
    );
    for (const folder of ["/r/x.reviewer", "/repo/.rvw/review"]) {
      expect(sourceError(folder, failure).message).toBe(
        `cannot read ${folder}: the entry findings is in the folder twice, under two spellings that differ only in case or Unicode form`,
      );
    }
  });
});
