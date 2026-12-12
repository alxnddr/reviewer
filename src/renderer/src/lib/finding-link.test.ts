import { describe, expect, it } from "vitest";
import type { Comment } from "../../../shared/review";
import { findingClaim, findingTarget } from "./finding-link";

// Where a `<Finding>` card goes and what it says, short of React: the catalog's matching rule
// read over the app's comments, and the claim line read off a body.

function comment(id: string, startLine: number, endLine: number, body = "**Claim**"): Comment {
  return {
    id: `c0000000-0000-4000-8000-00000000000${id}`,
    file: "src/a.ts",
    side: "additions",
    startLine,
    endLine,
    body,
  };
}

describe("findingTarget", () => {
  const comments = [comment("1", 10, 14), comment("2", 12, 12), comment("3", 30, 30)];
  const at = (startLine: number, endLine: number) => ({
    path: "src/a.ts",
    span: { side: "additions" as const, startLine, endLine },
  });

  it("opens the one comment whose anchor the place is, though another overlaps it", () => {
    expect(findingTarget(comments, at(12, 12))?.id).toBe(comments[1]?.id);
    expect(findingTarget(comments, at(10, 14))?.id).toBe(comments[0]?.id);
  });

  it("opens nothing for a place that only overlaps a comment, or names none", () => {
    expect(findingTarget(comments, at(29, 31))).toBeNull();
    expect(findingTarget(comments, at(11, 12))).toBeNull();
    expect(findingTarget(comments, at(50, 50))).toBeNull();
    expect(findingTarget([], at(12, 12))).toBeNull();
  });

  // The session's comments are not the artifact's: the reader adds and deletes them in the app,
  // and an added one carries no origin. Neither may move a card to a comment the author did not
  // name — it may only fall quiet.
  it("is not captured by a comment the reader adds inside the named one's lines", () => {
    const added = comment("4", 12, 12);
    expect(findingTarget([comment("1", 10, 14), added], at(10, 14))?.id).toBe(
      comment("1", 10, 14).id,
    );
    // A twin of the named anchor makes the place ambiguous: quiet, not a guess between them.
    expect(findingTarget([comment("1", 10, 14), comment("5", 10, 14)], at(10, 14))).toBeNull();
  });

  it("falls quiet, rather than opening an overlapping comment, once the named one is deleted", () => {
    const remaining = [comment("1", 10, 14), comment("3", 30, 30)];
    expect(findingTarget(remaining, at(12, 12))).toBeNull();
  });
});

describe("findingClaim", () => {
  it("reads the bold claim a body opens with, without its markers", () => {
    expect(findingClaim("**Acks are dropped on reconnect**\n\nThe resume path skips …")).toEqual([
      { code: false, text: "Acks are dropped on reconnect" },
    ]);
  });

  it("keeps code runs flagged and the spaces around them", () => {
    expect(findingClaim("**`resume()` skips the last ack**\n\nmore")).toEqual([
      { code: true, text: "resume()" },
      { code: false, text: " skips the last ack" },
    ]);
  });

  it("stops at the first line break of a body that opens with a paragraph", () => {
    expect(findingClaim("One line\nand the next")).toEqual([{ code: false, text: "One line" }]);
    expect(findingClaim("Uses `foo` badly.\n\nWhy.")).toEqual([
      { code: false, text: "Uses " },
      { code: true, text: "foo" },
      { code: false, text: " badly." },
    ]);
  });
});
