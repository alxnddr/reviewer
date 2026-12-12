import { describe, expect, it } from "vitest";
import { reviewKindOf } from "./review-kind";

// The kind is told by the name alone, before anything is read, so these are the whole contract.

describe("reviewKindOf", () => {
  it.each([
    ["x.reviewer", "folder"],
    ["/abs/x.reviewer/", "folder"],
    ["x.reviewer//", "folder"],
    ["dir/x.reviewer.zip", "zip"],
    ["x.reviewer.json", "json"],
  ] as const)("reads %j as a %s", (path, kind) => {
    expect(reviewKindOf(path)).toBe(kind);
  });

  it.each([
    "x.json",
    "x.zip",
    "x.Reviewer",
    "x.reviewer.txt",
    ".reviewer",
    "dir/.reviewer.zip",
    "x.reviewer/review.json",
    "",
  ])("reads %j as no review", (path) => {
    expect(reviewKindOf(path)).toBeNull();
  });
});
