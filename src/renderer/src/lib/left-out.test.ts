import { describe, expect, it } from "vitest";
import { editedSinceAt, leftOutAt, leftOutList, type LeftOutPlace } from "./left-out";

describe("leftOutAt", () => {
  const LEFT_OUT = { fields: ["overview"], moreFields: 0, wholeFileRanges: 0 };
  const PLACES: LeftOutPlace[] = ["overview", "rail"];
  const drawnAt = (leftOut: typeof LEFT_OUT | null, hasOverview: boolean): LeftOutPlace[] =>
    PLACES.filter((place) => leftOutAt(place, leftOut, hasOverview) !== null);

  it("draws the line under the overview's title for a review that has an overview", () => {
    expect(drawnAt(LEFT_OUT, true)).toEqual(["overview"]);
    expect(leftOutAt("overview", LEFT_OUT, true)).toBe(LEFT_OUT);
  });

  it("draws it at the head of the rail for a review with no overview, a left-out one among them", () => {
    expect(drawnAt(LEFT_OUT, false)).toEqual(["rail"]);
    expect(leftOutAt("rail", LEFT_OUT, false)).toBe(LEFT_OUT);
  });

  it("draws it nowhere when nothing was left out", () => {
    expect(drawnAt(null, true)).toEqual([]);
    expect(drawnAt(null, false)).toEqual([]);
  });
});

describe("leftOutList", () => {
  it("lists the field names as they are", () => {
    expect(leftOutList({ fields: ["focus", "visual"], moreFields: 0, wholeFileRanges: 0 })).toEqual(
      { fields: ["focus", "visual"], files: [], counts: [] },
    );
  });

  it("counts the names past the ones it lists, and the whole-file ranges, in words", () => {
    expect(leftOutList({ fields: ["focus"], moreFields: 3, wholeFileRanges: 2 })).toEqual({
      fields: ["focus"],
      files: [],
      counts: ["3 more fields", "2 ranges that cover a whole file"],
    });
  });

  it("says one of each in the singular, and no 'more' with nothing named before it", () => {
    expect(leftOutList({ fields: [], moreFields: 1, wholeFileRanges: 1 })).toEqual({
      fields: [],
      files: [],
      counts: ["1 field", "1 range that covers a whole file"],
    });
  });

  it("lists the files of a folder it does not read, and counts the rest", () => {
    expect(
      leftOutList({
        fields: [],
        moreFields: 0,
        wholeFileRanges: 0,
        files: ["notes.txt"],
        moreFiles: 2,
      }),
    ).toEqual({ fields: [], files: ["notes.txt"], counts: ["2 more files"] });
  });
});

describe("editedSinceAt", () => {
  it("draws the line only for a folder or zip whose digest differs, where the left-out line goes", () => {
    expect(editedSinceAt("overview", "differs", true)).toBe(true);
    expect(editedSinceAt("rail", "differs", true)).toBe(false);
    expect(editedSinceAt("rail", "differs", false)).toBe(true);
    expect(editedSinceAt("overview", "matches", true)).toBe(false);
    expect(editedSinceAt("overview", "absent", true)).toBe(false);
    expect(editedSinceAt("overview", null, true)).toBe(false);
  });
});
