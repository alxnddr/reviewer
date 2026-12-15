import { describe, expect, it } from "vitest";
import { leftOutOf, ReviewLeftOut, withoutUnknownKeys } from "./review-left-out";

describe("withoutUnknownKeys", () => {
  const member = (value: unknown, key: string): unknown =>
    typeof value === "object" && value !== null
      ? Object.entries(value).find(([name]) => name === key)?.[1]
      : undefined;

  it("removes a key at the path reported and nowhere else", () => {
    const document = { note: "top", layers: [{ note: "layer's own", label: "L", focus: 1 }] };
    const reported = [
      { path: [], keys: ["note"] },
      { path: ["layers", 0], keys: ["focus"] },
    ];

    expect(withoutUnknownKeys(document, reported)).toEqual({
      layers: [{ note: "layer's own", label: "L" }],
    });
  });

  it("copies only what lies on a reported path: everything else is the input's own value", () => {
    const untouched = { kind: "flow", lines: [{ depth: 0 }] };
    const sibling = { label: "B" };
    const document = {
      overview: { title: "T", visual: untouched },
      layers: [{ label: "A", focus: 1 }, sibling],
    };
    const result = withoutUnknownKeys(document, [{ path: ["layers", 0], keys: ["focus"] }]);

    expect(result).toEqual({
      overview: { title: "T", visual: untouched },
      layers: [{ label: "A" }, sibling],
    });
    expect(member(result, "overview")).toBe(document.overview);
    expect(member(member(result, "layers"), "1")).toBe(sibling);
    expect(document.layers[0]).toEqual({ label: "A", focus: 1 });
  });

  it("does not go into what lies off the reported paths, however deep it is", () => {
    let deep: unknown[] = [];
    for (let level = 0; level < 100_000; level += 1) {
      deep = [deep];
    }
    const document = { comments: [{ body: "b", deep }], layers: [{ label: "A", focus: 1 }] };
    const result = withoutUnknownKeys(document, [{ path: ["layers", 0], keys: ["focus"] }]);

    expect(member(result, "comments")).toBe(document.comments);
  });
});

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

  it("names a review folder's files apart from its keys, bounded the same way", () => {
    const files = Array.from({ length: 13 }, (_, index) => `layers/${index}-${"x".repeat(90)}.md`);
    const record = leftOutOf([], 0, ["notes.txt", "notes.txt", ...files]);

    expect(record).toEqual({
      fields: [],
      moreFields: 0,
      wholeFileRanges: 0,
      files: ["notes.txt", ...files.slice(0, 11).map((path) => `${path.slice(0, 80)}…`)],
      moreFiles: 2,
    });
    expect(ReviewLeftOut.safeParse(record).success).toBe(true);
  });
});
