import { describe, expect, it } from "vitest";
import { ONE_HUNK_PATCH, RENAME_WITH_EDIT_PATCH } from "../../../shared/diff/fixtures";
import { parsePatch } from "../../../shared/diff/patch";
import {
  compareSideText,
  compareSource,
  planCompare,
  fenceCacheKey,
  fenceContents,
  fenceLanguage,
  fenceRows,
  figureFiles,
  outsideDiffPaths,
  lineMarker,
  MAX_RESERVED_ROWS,
  planExcerpt,
  planAnchorSlice,
  planSlice,
  reservedHeight,
  WHOLE_FILE_EXCERPT_LINES,
} from "./document-figures";

const files = parsePatch(ONE_HUNK_PATCH, "figures-test");
const at = { side: "additions" as const, startLine: 10, endLine: 12 };

describe("figureFiles", () => {
  it("reads every diff phase as coming, here or not coming", () => {
    expect(figureFiles(null, false)).toEqual({ phase: "loading" });
    expect(figureFiles({ phase: "idle" }, false)).toEqual({ phase: "loading" });
    expect(figureFiles({ phase: "loading" }, false)).toEqual({ phase: "loading" });
    expect(figureFiles({ phase: "loaded", loadId: 1, files }, false)).toEqual({
      phase: "loaded",
      files,
      whole: true,
    });
    expect(figureFiles({ phase: "empty" }, false)).toEqual({
      phase: "loaded",
      files: [],
      whole: true,
    });
    expect(figureFiles({ phase: "unreadable" }, false)).toEqual({ phase: "unavailable" });
    expect(figureFiles({ phase: "failed", failure: { code: "gitMissing" } }, false)).toEqual({
      phase: "unavailable",
    });
  });

  it("says when the loaded diff is only some of the review's commits", () => {
    expect(figureFiles({ phase: "loaded", loadId: 1, files }, true)).toEqual({
      phase: "loaded",
      files,
      whole: false,
    });
  });
});

describe("outsideDiffPaths", () => {
  it("lists the whole diff's paths once it has loaded", () => {
    expect(outsideDiffPaths({ phase: "loaded", files, whole: true })).toEqual(
      new Set(files.map((file) => file.path)),
    );
  });

  it("cannot tell outside the diff from not shown before the diff loads, or on a narrowed session", () => {
    expect(outsideDiffPaths({ phase: "loading" })).toBeNull();
    expect(outsideDiffPaths({ phase: "unavailable" })).toBeNull();
    // A file changed only in the commits left out is missing here without being unchanged.
    expect(outsideDiffPaths({ phase: "loaded", files, whole: false })).toBeNull();
  });
});

describe("planSlice", () => {
  it("reserves the range's own length while the diff loads", () => {
    expect(planSlice({ phase: "loading" }, "src/foo.ts", at)).toEqual({ kind: "loading", rows: 3 });
  });

  it("cuts the slice from the loaded diff", () => {
    const plan = planSlice({ phase: "loaded", files, whole: true }, "src/foo.ts", at);
    expect(plan.kind).toBe("drawn");
    expect(plan.kind === "drawn" ? plan.slice.rows.unified : 0).toBe(4);
  });

  it("says missing for a file or a range the loaded diff does not carry", () => {
    expect(planSlice({ phase: "loaded", files, whole: true }, "src/gone.ts", at)).toEqual({
      kind: "missing",
    });
    expect(
      planSlice({ phase: "loaded", files, whole: true }, "src/foo.ts", {
        ...at,
        startLine: 1,
        endLine: 30,
      }),
    ).toEqual({ kind: "missing" });
  });

  it("says unavailable when there is no diff to cut from", () => {
    expect(planSlice({ phase: "unavailable" }, "src/foo.ts", at)).toEqual({ kind: "unavailable" });
  });

  // A narrowed session's hunks are numbered against its subrange, not the range the gate placed
  // against: a hunk that covers the span may hold another version's lines under those numbers.
  it("says unavailable on a narrowed diff, even where one of its hunks covers the span", () => {
    expect(planSlice({ phase: "loaded", files, whole: false }, "src/foo.ts", at)).toEqual({
      kind: "unavailable",
    });
  });
});

describe("planAnchorSlice", () => {
  const renamed = parsePatch(RENAME_WITH_EDIT_PATCH, "figures-rename");

  it("cuts a comment's lines as a tag's, from its current path", () => {
    const anchor = { file: "src/foo.ts", ...at };
    expect(planAnchorSlice({ phase: "loaded", files, whole: true }, anchor)).toEqual(
      planSlice({ phase: "loaded", files, whole: true }, "src/foo.ts", at),
    );
  });

  it("places an anchor authored before a rename on the renamed file, as anchoring does", () => {
    const anchor = { file: "newname.txt", side: "deletions" as const, startLine: 2, endLine: 2 };
    expect(planAnchorSlice({ phase: "loaded", files: renamed, whole: true }, anchor)).toMatchObject(
      { kind: "drawn" },
    );
  });

  it("reserves the anchor's rows while the diff is coming", () => {
    expect(planAnchorSlice({ phase: "loading" }, { file: "a.ts", ...at })).toEqual({
      kind: "loading",
      rows: 3,
    });
  });
});

describe("lineMarker", () => {
  it("spells a line or a range the way the grammar does", () => {
    expect(lineMarker({ side: "additions", startLine: 12, endLine: 12 })).toBe(":12");
    expect(lineMarker({ side: "deletions", startLine: 12, endLine: 20 })).toBe(":12-20");
  });
});

describe("fenceLanguage", () => {
  it("reads an extension or a language id, as a filename would", () => {
    expect(fenceLanguage("ts")).toBe("typescript");
    expect(fenceLanguage("TypeScript")).toBe("typescript");
    expect(fenceLanguage("py")).toBe("python");
    expect(fenceLanguage("rust")).toBe("rust");
    expect(fenceLanguage("diff")).toBe("diff");
  });

  it("leaves a fence with no language, plain text, or an unknown name plain", () => {
    expect(fenceLanguage(null)).toBeNull();
    expect(fenceLanguage("")).toBeNull();
    expect(fenceLanguage("text")).toBeNull();
    expect(fenceLanguage("not-a-language")).toBeNull();
  });
});

describe("fence geometry and identity", () => {
  it("counts the author's lines, not the newline remark appends", () => {
    expect(fenceContents("a\nb\n")).toBe("a\nb");
    expect(fenceRows("a\nb\n")).toBe(2);
    expect(fenceRows("one")).toBe(1);
  });

  it("keys the highlight cache on the grammar and the text", () => {
    const key = fenceCacheKey("typescript", "const a = 1;");
    expect(fenceCacheKey("typescript", "const a = 1;")).toBe(key);
    expect(fenceCacheKey("typescript", "const a = 2;")).not.toBe(key);
    expect(fenceCacheKey("javascript", "const a = 1;")).not.toBe(key);
  });

  it("reserves rows at the line height plus the frame's padding", () => {
    expect(reservedHeight(4, 20, 16)).toBe(96);
  });
});

describe("planExcerpt", () => {
  const source = { repoPath: "/repo", ref: "main" };
  const lines = (count: number): string =>
    Array.from({ length: count }, (_, index) => `line ${index + 1}\n`).join("");
  const range = (startLine: number, endLine: number) => ({
    side: "additions" as const,
    startLine,
    endLine,
  });

  it("reserves exactly the rows a range will draw before the read lands", () => {
    expect(planExcerpt(source, { kind: "loading" }, "a.ts", range(20, 34))).toEqual({
      kind: "loading",
      rows: 15,
    });
    const drawn = planExcerpt(source, { kind: "present", text: lines(40) }, "a.ts", range(20, 34));
    expect(drawn).toMatchObject({ kind: "drawn", total: null, excerpt: { rows: 15 } });
  });

  it("says why there are no lines, in the gate's own terms", () => {
    expect(planExcerpt(null, { kind: "loading" }, "a.ts", range(1, 2))).toEqual({
      kind: "unavailable",
      why: "noCheckout",
    });
    expect(planExcerpt(source, { kind: "failed" }, "a.ts", range(1, 2))).toEqual({
      kind: "unavailable",
      why: "unread",
    });
    expect(planExcerpt(source, { kind: "absent" }, "a.ts", range(1, 2))).toEqual({
      kind: "absent",
    });
    expect(planExcerpt(source, { kind: "present", text: "PNG\u0000" }, "a.png", null)).toEqual({
      kind: "binary",
    });
    expect(planExcerpt(source, { kind: "present", text: lines(3) }, "a.ts", range(5, 6))).toEqual({
      kind: "beyond",
      lines: 3,
    });
    expect(planExcerpt(source, { kind: "present", text: "" }, "a.ts", null)).toEqual({
      kind: "beyond",
      lines: 0,
    });
  });

  it("shows a whole file's opening, and says how long the file is when that is not all of it", () => {
    const short = planExcerpt(source, { kind: "present", text: lines(12) }, "a.ts", null);
    expect(short).toMatchObject({ kind: "drawn", total: null, excerpt: { rows: 12 } });
    const long = planExcerpt(
      source,
      { kind: "present", text: lines(WHOLE_FILE_EXCERPT_LINES + 50) },
      "a.ts",
      null,
    );
    expect(long).toMatchObject({
      kind: "drawn",
      total: WHOLE_FILE_EXCERPT_LINES + 50,
      excerpt: { rows: WHOLE_FILE_EXCERPT_LINES },
    });
  });
});

describe("compareSource", () => {
  const loaded = { phase: "loaded" as const, files, whole: true };
  const old = { side: "deletions" as const, startLine: 10, endLine: 12 };
  const outside = { side: "additions" as const, startLine: 1, endLine: 3 };

  it("reads a range inside a hunk from the diff, on either side", () => {
    expect(compareSource(loaded, "src/foo.ts", at)).toEqual({
      kind: "diff",
      lines: ["ctx10", "new11", "new12"],
    });
    expect(compareSource(loaded, "src/foo.ts", old)).toEqual({
      kind: "diff",
      lines: ["ctx10", "old11", "ctx12"],
    });
  });

  it("reads any other new-side range at the head, and has nowhere to read an old side", () => {
    expect(compareSource(loaded, "src/foo.ts", outside)).toEqual({ kind: "head" });
    expect(compareSource(loaded, "src/other.ts", outside)).toEqual({ kind: "head" });
    expect(compareSource(loaded, "src/foo.ts", { ...old, startLine: 1, endLine: 2 })).toEqual({
      kind: "missing",
    });
  });

  it("waits for the diff, and without one reads only what the head can give", () => {
    expect(compareSource({ phase: "loading" }, "src/foo.ts", at)).toEqual({ kind: "loading" });
    expect(compareSource({ phase: "unavailable" }, "src/foo.ts", at)).toEqual({ kind: "head" });
    expect(compareSource({ phase: "unavailable" }, "src/foo.ts", old)).toEqual({
      kind: "unavailable",
    });
  });

  // `planSlice`'s narrowed case: the subrange's hunks cover both spans here, but their numbers
  // are not the authored ones — so the new side is read at the head and the old side nowhere.
  it("reads nothing from a narrowed diff: the new side at the head, the old side unavailable", () => {
    const narrowed = { ...loaded, whole: false };
    expect(compareSource(narrowed, "src/foo.ts", at)).toEqual({ kind: "head" });
    expect(compareSource(narrowed, "src/foo.ts", old)).toEqual({ kind: "unavailable" });
  });
});

describe("compareSideText", () => {
  const source = { repoPath: "/repo", ref: "main" } as unknown as Parameters<
    typeof compareSideText
  >[1];
  const range = { side: "additions" as const, startLine: 2, endLine: 3 };
  const head = { kind: "head" } as const;

  it("takes lines from the diff as they are, and from the head cut to the range", () => {
    expect(
      compareSideText({ kind: "diff", lines: ["x"] }, null, { kind: "loading" }, "a.ts", range),
    ).toEqual({ kind: "lines", side: { path: "a.ts", startLine: 2, lines: ["x"] } });
    expect(
      compareSideText(head, source, { kind: "present", text: "l1\nl2\nl3\nl4\n" }, "a.ts", range),
    ).toEqual({ kind: "lines", side: { path: "a.ts", startLine: 2, lines: ["l2", "l3"] } });
    expect(
      compareSideText(head, source, { kind: "present", text: "l1\nl2\n" }, "a.ts", range),
    ).toEqual({ kind: "lines", side: { path: "a.ts", startLine: 2, lines: ["l2"] } });
  });

  it("says why a head side has no lines", () => {
    expect(compareSideText(head, null, { kind: "loading" }, "a.ts", range)).toEqual({
      kind: "unavailable",
      why: "noCheckout",
    });
    expect(compareSideText(head, source, { kind: "loading" }, "a.ts", range)).toEqual({
      kind: "loading",
      rows: 2,
    });
    expect(compareSideText(head, source, { kind: "failed" }, "a.ts", range)).toEqual({
      kind: "unavailable",
      why: "unread",
    });
    expect(compareSideText(head, source, { kind: "absent" }, "a.ts", range)).toEqual({
      kind: "missing",
    });
    expect(
      compareSideText(head, source, { kind: "present", text: "only\n" }, "a.ts", range),
    ).toEqual({ kind: "missing" });
    expect(
      compareSideText(head, source, { kind: "present", text: "a\u0000b" }, "a.ts", range),
    ).toEqual({ kind: "missing" });
  });
});

describe("planCompare", () => {
  const lines = (path: string, values: string[]) =>
    ({ kind: "lines", side: { path, startLine: 1, lines: values } }) as const;

  it("draws two sides that have lines", () => {
    const plan = planCompare(lines("a.ts", ["x", "y"]), lines("b.ts", ["x", "z"]), "diff");
    expect(plan.kind).toBe("drawn");
    expect(plan.kind === "drawn" ? plan.figure.rows : null).toEqual({ unified: 3, split: 2 });
  });

  it("reserves the taller side while either is loading", () => {
    expect(planCompare(lines("a.ts", ["x"]), { kind: "loading", rows: 7 }, "diff")).toEqual({
      kind: "loading",
      rows: 7,
    });
    expect(
      planCompare({ kind: "loading", rows: 2 }, lines("a.ts", ["x", "y", "z"]), "diff"),
    ).toEqual({
      kind: "loading",
      rows: 3,
    });
  });

  it("lets a side that cannot be drawn decide before one still loading", () => {
    expect(planCompare({ kind: "loading", rows: 2 }, { kind: "missing" }, "diff")).toEqual({
      kind: "missing",
    });
    expect(
      planCompare({ kind: "unavailable", why: "noCheckout" }, { kind: "loading", rows: 2 }, "diff"),
    ).toEqual({ kind: "unavailable", why: "noCheckout" });
    expect(
      planCompare({ kind: "unavailable", why: "unread" }, { kind: "missing" }, "diff"),
    ).toEqual({
      kind: "missing",
    });
  });

  it("draws the two sides as columns in side mode, reserving the taller one", () => {
    const plan = planCompare(lines("a.ts", ["x", "y", "z"]), lines("b.css", ["x"]), "side");
    expect(plan.kind).toBe("columns");
    if (plan.kind !== "columns") {
      return;
    }
    expect(plan.columns.rows).toBe(3);
    expect(plan.columns.left.rows).toBe(3);
    expect(plan.columns.right.rows).toBe(1);
  });

  it("decides missing, unavailable and loading the same way in either mode", () => {
    for (const mode of ["diff", "side"] as const) {
      expect(planCompare({ kind: "loading", rows: 2 }, { kind: "missing" }, mode)).toEqual({
        kind: "missing",
      });
      expect(planCompare(lines("a.ts", ["x"]), { kind: "loading", rows: 7 }, mode)).toEqual({
        kind: "loading",
        rows: 7,
      });
    }
  });
});

// A reservation is read off the authored range, which an ungated artifact can make as long as a
// safe integer: every loading arm stops at the ceiling rather than reserving billions of pixels.
describe("reservations for an ungated range", () => {
  const huge = { side: "additions" as const, startLine: 1, endLine: 99_999_999 };
  const source = { repoPath: "/repo", ref: "main" };

  it("reserve at most MAX_RESERVED_ROWS in every loading arm", () => {
    expect(planSlice({ phase: "loading" }, "a.ts", huge)).toEqual({
      kind: "loading",
      rows: MAX_RESERVED_ROWS,
    });
    expect(planExcerpt(source, { kind: "loading" }, "a.ts", huge)).toEqual({
      kind: "loading",
      rows: MAX_RESERVED_ROWS,
    });
    const side = compareSideText({ kind: "head" }, source, { kind: "loading" }, "a.ts", huge);
    expect(side).toEqual({ kind: "loading", rows: MAX_RESERVED_ROWS });
    expect(planCompare(side, side, "diff")).toEqual({ kind: "loading", rows: MAX_RESERVED_ROWS });
    expect(compareSideText({ kind: "loading" }, source, { kind: "loading" }, "a.ts", huge)).toEqual(
      { kind: "loading", rows: MAX_RESERVED_ROWS },
    );
  });

  it("leaves a range under the ceiling at its own length", () => {
    const span = { side: "additions" as const, startLine: 1, endLine: MAX_RESERVED_ROWS };
    expect(planSlice({ phase: "loading" }, "a.ts", span)).toEqual({
      kind: "loading",
      rows: MAX_RESERVED_ROWS,
    });
    expect(planSlice({ phase: "loading" }, "a.ts", { ...span, endLine: 41 })).toEqual({
      kind: "loading",
      rows: 41,
    });
  });
});
