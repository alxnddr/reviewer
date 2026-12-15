import { describe, expect, it } from "vitest";
import { nearestPlace } from "./review-problem-text";

describe("nearestPlace: the one place a missed anchor most likely meant", () => {
  const at = (startLine: number, endLine: number, side: "additions" | "deletions" = "additions") =>
    ({ file: "a.ts", side, startLine, endLine }) as const;
  const hunks = [
    { startLine: 10, endLine: 14 },
    { startLine: 30, endLine: 40 },
  ];

  it("cuts a range that runs past a hunk's edge to its lines inside it", () => {
    expect(nearestPlace(at(12, 20), hunks)).toEqual({ anchor: at(12, 14), fit: "inside" });
  });

  it("takes the hunk sharing the most lines when a range straddles two", () => {
    expect(nearestPlace(at(13, 33), hunks)).toEqual({ anchor: at(30, 33), fit: "inside" });
  });

  it("offers the nearest hunk whole when the range overlaps none, on the range's side", () => {
    expect(nearestPlace(at(18, 19, "deletions"), hunks)).toEqual({
      anchor: at(10, 14, "deletions"),
      fit: "extent",
    });
    expect(nearestPlace(at(25, 26), hunks)?.anchor).toEqual(at(30, 40));
  });

  it("offers nothing on a side with no hunk", () => {
    expect(nearestPlace(at(1, 2), [])).toBeNull();
  });
});
