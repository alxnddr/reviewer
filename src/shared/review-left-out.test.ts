import { describe, expect, it } from "vitest";
import { leftOutOf, mergeLeftOut, ReviewLeftOut, withoutUnknownKeys } from "./review-left-out";

// The record's own rules, and the removal's two properties a whole open cannot show: where a key
// is removed, and what is shared rather than copied. What a read leaves out of a file is held
// through `importReview` in `review.test.ts`, which is where a reader meets it.

describe("withoutUnknownKeys", () => {
  /** `value[key]` for an object or array, else undefined. */
  const member = (value: unknown, key: string): unknown =>
    typeof value === "object" && value !== null
      ? Object.entries(value).find(([name]) => name === key)?.[1]
      : undefined;

  it("removes a key at the path reported and nowhere else", () => {
    // `note` is reported at the root only. The layer is on a reported path too (its `focus`), so
    // the removal walks through it, and its own `note` stays.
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
    // Shared, not copied: an object off the path is the same reference.
    expect(member(result, "overview")).toBe(document.overview);
    expect(member(member(result, "layers"), "1")).toBe(sibling);
    // And the input is left as it was.
    expect(document.layers[0]).toEqual({ label: "A", focus: 1 });
  });

  it("does not go into what lies off the reported paths, however deep it is", () => {
    let deep: unknown[] = [];
    for (let level = 0; level < 100_000; level += 1) {
      deep = [deep];
    }
    const document = { comments: [{ body: "b", deep }], layers: [{ label: "A", focus: 1 }] };
    const result = withoutUnknownKeys(document, [{ path: ["layers", 0], keys: ["focus"] }]);

    // `toBe`, not `toEqual`: a deep comparison would recurse 100000 levels itself.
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

describe("mergeLeftOut", () => {
  it("is either record when the other is null, and null when both are", () => {
    const record = leftOutOf(["focus"], 0);
    expect(mergeLeftOut(record, null)).toBe(record);
    expect(mergeLeftOut(null, record)).toBe(record);
    expect(mergeLeftOut(null, null)).toBeNull();
  });

  it("names each key and file once, adds the counts, and leaves bounded names as they were", () => {
    const long = "k".repeat(60);
    const json = leftOutOf(["focus", long], 2);
    const folder = leftOutOf(["focus", "visual"], 1, ["notes.txt"]);
    const merged = mergeLeftOut(json, folder);
    expect(merged).toEqual({
      fields: ["focus", `${"k".repeat(40)}…`, "visual"],
      moreFields: 0,
      wholeFileRanges: 3,
      files: ["notes.txt"],
      moreFiles: 0,
    });
    expect(ReviewLeftOut.safeParse(merged).success).toBe(true);
  });

  it("keeps counting past the twelfth name, and keeps the counts each record carried", () => {
    const names = Array.from({ length: 13 }, (_, index) => `key${index}`);
    const merged = mergeLeftOut(leftOutOf(names, 0), leftOutOf(["other"], 0));
    expect(merged?.fields).toEqual(names.slice(0, 12));
    // key12, counted by the first record, and "other", past the twelfth name of the merge.
    expect(merged?.moreFields).toBe(2);
    expect(merged !== null && "files" in merged).toBe(false);
  });
});
