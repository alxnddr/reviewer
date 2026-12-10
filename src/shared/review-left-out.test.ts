import { describe, expect, it } from "vitest";
import { leftOutOf, ReviewLeftOut } from "./review-left-out";

// The record's own rules. What a read leaves out of a file is held through `importReview` in
// `review.test.ts`, which is where a reader meets it.

describe("leftOutOf", () => {
  it("is null when nothing was left out", () => {
    expect(leftOutOf([], 0)).toBeNull();
  });

  it("names each key once, in the order it was first met", () => {
    expect(leftOutOf(["focus", "visual", "focus"], 1)).toEqual({
      fields: ["focus", "visual"],
      moreFields: 0,
      wholeFileRanges: 1,
    });
  });

  it("counts the keys past the twelfth instead of naming them", () => {
    const names = Array.from({ length: 15 }, (_, index) => `key${index}`);

    expect(leftOutOf([...names, "key14"], 0)).toEqual({
      fields: names.slice(0, 12),
      moreFields: 3,
      wholeFileRanges: 0,
    });
  });

  it("strips what cannot be shown, and counts a name that was nothing else", () => {
    expect(leftOutOf(["fo‮cus", "\u0007\u0007"], 0)).toEqual({
      fields: ["focus"],
      moreFields: 1,
      wholeFileRanges: 0,
    });
  });

  it("is a record its own schema parses back, as the session store reads it from disk", () => {
    const record = leftOutOf(["k".repeat(5_000)], 0);

    expect(ReviewLeftOut.safeParse(record).success).toBe(true);
  });
});
