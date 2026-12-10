import { describe, expect, it } from "vitest";
import { leftOutList } from "./left-out";

describe("leftOutList", () => {
  it("lists the field names as they are", () => {
    expect(leftOutList({ fields: ["focus", "visual"], moreFields: 0, wholeFileRanges: 0 })).toEqual(
      { fields: ["focus", "visual"], counts: [] },
    );
  });

  it("counts the names past the ones it lists, and the whole-file ranges, in words", () => {
    expect(leftOutList({ fields: ["focus"], moreFields: 3, wholeFileRanges: 2 })).toEqual({
      fields: ["focus"],
      counts: ["3 more fields", "2 ranges that cover a whole file"],
    });
  });

  it("says one of each in the singular, and no 'more' with nothing named before it", () => {
    expect(leftOutList({ fields: [], moreFields: 1, wholeFileRanges: 1 })).toEqual({
      fields: [],
      counts: ["1 field", "1 range that covers a whole file"],
    });
  });
});
