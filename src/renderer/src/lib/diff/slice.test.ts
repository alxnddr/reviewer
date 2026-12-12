import { describe, expect, it } from "vitest";
import {
  MULTI_STATUS_PATCH,
  ONE_HUNK_PATCH,
  SPACED_NAME_PATCH,
  TWO_HUNKS_PATCH,
} from "../../../../shared/diff/fixtures";
import { parsePatch, type PatchFile } from "../../../../shared/diff/patch";
import { walkFileLines } from "../../../../shared/diff/walk";
import type { ReferenceSpan } from "../../../../shared/markdown";
import {
  compareCacheKey,
  compareColumns,
  compareFigure,
  comparePatch,
  diffSlice,
  hunkLines,
  excerptCacheKey,
  excerptPatch,
  focusSelection,
  headExcerpt,
  sliceCacheKey,
  sliceDiffStyle,
  slicePatch,
  sliceRows,
} from "./slice";

// The slice is patch text the app writes and Pierre parses, so each case asserts both halves:
// the text (what was selected, and the header that numbers it) and the parse (that the library
// reads it back as the same lines at the same numbers — the property the diff pane's own
// rendering depends on).

function fileOf(patch: string, path: string): PatchFile {
  const file = parsePatch(patch, `slice-test:${path}`).find((candidate) => candidate.path === path);
  if (file === undefined) {
    throw new Error(`fixture has no file ${path}`);
  }
  return file;
}

const foo = fileOf(ONE_HUNK_PATCH, "src/foo.ts");

function span(startLine: number, endLine: number, side: ReferenceSpan["side"] = "additions") {
  return { side, startLine, endLine };
}

/** The parsed slice's rows as `marker+number:text`, read through the same walk the app reads
 * every diff with — so the assertion is about what Pierre will draw, not about the text. */
function drawn(file: PatchFile, at: ReferenceSpan): string[] {
  const slice = diffSlice(file, at);
  if (slice === null) {
    throw new Error("slice did not place");
  }
  const rows: string[] = [];
  walkFileLines(slice.fileDiff, (line) => {
    const texts =
      line.side === "additions" ? slice.fileDiff.additionLines : slice.fileDiff.deletionLines;
    const marker = line.kind === "context" ? " " : line.side === "additions" ? "+" : "-";
    if (line.kind !== "context" || line.side === "additions") {
      rows.push(`${marker}${line.lineNumber}:${(texts[line.index] ?? "").trimEnd()}`);
    }
  });
  return rows;
}

describe("slicePatch", () => {
  it("cuts an additions range with the line it replaced, numbered as in the file", () => {
    // ONE_HUNK_PATCH: context 8–10, `-old11` replaced by `+new11..13`, context 14–16 (new).
    expect(slicePatch(foo, span(10, 12))?.text).toBe(
      [
        "diff --git a/src/foo.ts b/src/foo.ts",
        "--- a/src/foo.ts",
        "+++ b/src/foo.ts",
        "@@ -10,2 +10,3 @@",
        " ctx10",
        "-old11",
        "+new11",
        "+new12",
        "",
      ].join("\n"),
    );
    expect(drawn(foo, span(10, 12))).toEqual([" 10:ctx10", "-11:old11", "+11:new11", "+12:new12"]);
  });

  it("counts rows for each layout and the changed lines on each side", () => {
    expect(slicePatch(foo, span(10, 12))).toMatchObject({
      rows: { unified: 4, split: 3 },
      changed: { deletions: 1, additions: 2 },
    });
  });

  it("cuts a deletions range with the additions that replaced it", () => {
    expect(drawn(foo, span(11, 12, "deletions"))).toEqual([
      "-11:old11",
      "+11:new11",
      "+12:new12",
      "+13:new13",
      " 14:ctx12",
    ]);
  });

  it("leaves a change that only touches an end of the range to its neighbour", () => {
    // 8–10 is the context just above the change: the change starts at the cursor 11, past the
    // range's end, so none of it comes along.
    expect(drawn(foo, span(8, 10))).toEqual([" 8:ctx8", " 9:ctx9", " 10:ctx10"]);
    expect(slicePatch(foo, span(8, 10))?.changed).toEqual({ deletions: 0, additions: 0 });
  });

  it("takes a pure deletion strictly inside an additions range, and not one at its edge", () => {
    const removal = fileOf(
      [
        "diff --git a/r.txt b/r.txt",
        "--- a/r.txt",
        "+++ b/r.txt",
        "@@ -1,4 +1,3 @@",
        " a",
        "-b",
        " c",
        " d",
        "",
      ].join("\n"),
      "r.txt",
    );
    // `-b` sits between new lines 1 and 2: inside 1–3, at the edge of 2–3.
    expect(drawn(removal, span(1, 3))).toEqual([" 1:a", "-2:b", " 2:c", " 3:d"]);
    expect(drawn(removal, span(2, 3))).toEqual([" 2:c", " 3:d"]);
  });

  it("takes only the old lines facing a range cut from the middle of a long rewrite", () => {
    // One change block: sixty old lines replaced by sixty new ones. Three new lines from its
    // middle bring the three old lines split draws beside them, never the other fifty-seven.
    const count = 60;
    const rewrite = fileOf(
      [
        "diff --git a/r.ts b/r.ts",
        "--- a/r.ts",
        "+++ b/r.ts",
        `@@ -1,${count} +1,${count} @@`,
        ...Array.from({ length: count }, (_, index) => `-old${index + 1}`),
        ...Array.from({ length: count }, (_, index) => `+new${index + 1}`),
        "",
      ].join("\n"),
      "r.ts",
    );
    expect(slicePatch(rewrite, span(20, 22))).toMatchObject({
      rows: { unified: 6, split: 3 },
      changed: { deletions: 3, additions: 3 },
    });
    expect(drawn(rewrite, span(20, 22))).toEqual([
      "-20:old20",
      "-21:old21",
      "-22:old22",
      "+20:new20",
      "+21:new21",
      "+22:new22",
    ]);
    // Reaching an end of the block takes the rest of the other side from that end.
    expect(slicePatch(rewrite, span(1, 2))?.changed).toEqual({ deletions: 2, additions: 2 });
    expect(slicePatch(rewrite, span(59, 60))?.changed).toEqual({ deletions: 2, additions: 2 });
    expect(slicePatch(rewrite, span(1, count))?.rows).toEqual({ unified: 120, split: 60 });
  });

  it("widens to the rest of the other side where the range holds an end of a lopsided change", () => {
    // Five old lines replaced by two: the range holding the last new line takes the old lines
    // from its own offset to the end; the one holding only the first takes just its partner.
    const lopsided = fileOf(
      [
        "diff --git a/l.ts b/l.ts",
        "--- a/l.ts",
        "+++ b/l.ts",
        "@@ -1,5 +1,2 @@",
        "-a1",
        "-a2",
        "-a3",
        "-a4",
        "-a5",
        "+b1",
        "+b2",
        "",
      ].join("\n"),
      "l.ts",
    );
    expect(drawn(lopsided, span(2, 2))).toEqual(["-2:a2", "-3:a3", "-4:a4", "-5:a5", "+2:b2"]);
    // Holding the first new line and not the last: from the start, up to its partner.
    expect(drawn(lopsided, span(1, 1))).toEqual(["-1:a1", "+1:b1"]);
    // A deletions range in the middle of the five faces no new line at all.
    expect(drawn(lopsided, span(3, 4, "deletions"))).toEqual(["-3:a3", "-4:a4"]);
  });

  it("writes git's empty-side header for a slice with rows on one side only", () => {
    const added = fileOf(MULTI_STATUS_PATCH, "added.txt");
    expect(slicePatch(added, span(1, 2))?.text).toContain("@@ -0,0 +1,2 @@");
    expect(drawn(added, span(2, 2))).toEqual(["+2:with two lines"]);
    const doomed = fileOf(MULTI_STATUS_PATCH, "doomed.txt");
    expect(slicePatch(doomed, span(2, 2, "deletions"))?.text).toContain("@@ -2,1 +0,0 @@");
  });

  it("cuts from the one hunk that covers the range, never across two", () => {
    const twoHunks = fileOf(TWO_HUNKS_PATCH, "src/two-hunks.txt");
    expect(drawn(twoHunks, span(29, 31))).toEqual([
      " 29:line29",
      "-30:line30",
      "+30:line30 changed",
      " 31:line31",
    ]);
    expect(slicePatch(twoHunks, span(5, 28))).toBeNull();
    expect(slicePatch(twoHunks, span(10, 12))).toBeNull();
    expect(diffSlice(twoHunks, span(5, 28))).toBeNull();
  });

  it("keeps a path with a space and a last line with no newline readable", () => {
    const spaced = fileOf(SPACED_NAME_PATCH, "sp ace.txt");
    const slice = diffSlice(spaced, span(1, 1));
    expect(slice?.fileDiff.name).toBe("sp ace.txt");
    expect(drawn(spaced, span(1, 1))).toEqual(["+1:x"]);

    const noNewline = fileOf(
      [
        "diff --git a/n.txt b/n.txt",
        "--- a/n.txt",
        "+++ b/n.txt",
        "@@ -1,1 +1,1 @@",
        "-before",
        "\\ No newline at end of file",
        "+after",
        "\\ No newline at end of file",
        "",
      ].join("\n"),
      "n.txt",
    );
    expect(drawn(noNewline, span(1, 1))).toEqual(["-1:before", "+1:after"]);
  });
});

describe("sliceCacheKey", () => {
  it("is the source file's own key plus the span, so no two slices share a cache entry", () => {
    const a = sliceCacheKey(foo, span(10, 12));
    expect(a.startsWith(foo.fileDiff.cacheKey ?? "-")).toBe(true);
    expect(a).not.toBe(sliceCacheKey(foo, span(10, 13)));
    expect(a).not.toBe(sliceCacheKey(foo, span(10, 12, "deletions")));
    expect(diffSlice(foo, span(10, 12))?.fileDiff.cacheKey).not.toBe(foo.fileDiff.cacheKey);
  });
});

describe("sliceDiffStyle / sliceRows", () => {
  it("honours the reader's layout where split has two columns to fill", () => {
    const both = { changed: { deletions: 1, additions: 2 } };
    expect(sliceDiffStyle("split", both)).toBe("split");
    expect(sliceDiffStyle("unified", both)).toBe("unified");
  });

  it("draws a one-sided slice unified, whatever the preference", () => {
    expect(sliceDiffStyle("split", { changed: { deletions: 0, additions: 3 } })).toBe("unified");
    expect(sliceDiffStyle("split", { changed: { deletions: 2, additions: 0 } })).toBe("unified");
    expect(sliceDiffStyle("split", { changed: { deletions: 0, additions: 0 } })).toBe("unified");
  });

  it("reads the row count of the layout it is drawn in", () => {
    const rows = { rows: { unified: 4, split: 3 } };
    expect(sliceRows(rows, "unified")).toBe(4);
    expect(sliceRows(rows, "split")).toBe(3);
  });
});

describe("excerptPatch", () => {
  const FILE = "l1\nl2\nl3\nl4\nl5\n";
  const SOURCE = { repoPath: "/repo", ref: "main" };

  it("writes the range as one hunk of context, numbered where it is in the file", () => {
    expect(excerptPatch("src/acks.ts", FILE, span(2, 4))).toBe(
      [
        "diff --git a/src/acks.ts b/src/acks.ts",
        "--- a/src/acks.ts",
        "+++ b/src/acks.ts",
        "@@ -2,3 +2,3 @@",
        " l2",
        " l3",
        " l4",
        "",
      ].join("\n"),
    );
  });

  it("says the last line has no newline the way git does, so the parse keeps it whole", () => {
    expect(excerptPatch("a.ts", "l1\nl2", span(2, 2))).toBe(
      "diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -2,1 +2,1 @@\n l2\n\\ No newline at end of file\n",
    );
  });

  it("cuts a range that runs past the end to the end, and draws nothing past it", () => {
    expect(excerptPatch("a.ts", FILE, span(4, 9))).toContain("@@ -4,2 +4,2 @@");
    expect(excerptPatch("a.ts", FILE, span(6, 9))).toBeNull();
    expect(excerptPatch("a.ts", "", span(1, 1))).toBeNull();
  });

  it("parses back as the same lines at the same numbers, all context", () => {
    const excerpt = headExcerpt(SOURCE, "src/acks.ts", FILE, span(2, 4));
    if (excerpt === null) {
      throw new Error("excerpt did not draw");
    }
    expect(excerpt.rows).toBe(3);
    const rows: string[] = [];
    walkFileLines(excerpt.fileDiff, (line) => {
      if (line.side === "additions") {
        rows.push(
          `${line.kind}:${line.lineNumber}:${(excerpt.fileDiff.additionLines[line.index] ?? "").trimEnd()}`,
        );
      }
    });
    expect(rows).toEqual(["context:2:l2", "context:3:l3", "context:4:l4"]);
    expect(excerpt.fileDiff.cacheKey).toContain(
      excerptCacheKey(SOURCE, "src/acks.ts", FILE, span(2, 4)),
    );
  });

  it("keys the highlight cache by what was read, so a moved branch is a new entry", () => {
    const before = excerptCacheKey(SOURCE, "a.ts", FILE, span(1, 2));
    expect(excerptCacheKey(SOURCE, "a.ts", `${FILE}l6\n`, span(1, 2))).not.toBe(before);
    expect(excerptCacheKey({ ...SOURCE, ref: "other" }, "a.ts", FILE, span(1, 2))).not.toBe(before);
    expect(excerptCacheKey(SOURCE, "a.ts", FILE, span(1, 3))).not.toBe(before);
  });
});

describe("hunkLines", () => {
  it("reads a span's side of its hunk, context included, without terminators", () => {
    expect(hunkLines(foo, span(10, 13))).toEqual(["ctx10", "new11", "new12", "new13"]);
    expect(hunkLines(foo, span(10, 12, "deletions"))).toEqual(["ctx10", "old11", "ctx12"]);
  });

  it("reads nothing for a span no single hunk covers", () => {
    expect(hunkLines(foo, span(2, 4))).toBeNull();
  });
});

describe("comparePatch", () => {
  const before = { path: "src/legacy/retry.ts", startLine: 120, lines: ["a", "b", "c", "d"] };
  const after = { path: "src/net/retry.ts", startLine: 4, lines: ["a", "B", "c", "d", "e"] };

  it("writes one hunk carrying both ranges whole, each side numbered in its own file", () => {
    const patch = comparePatch(before, after);
    expect(patch?.text).toBe(
      [
        "diff --git a/src/legacy/retry.ts b/src/net/retry.ts",
        "--- a/src/legacy/retry.ts",
        "+++ b/src/net/retry.ts",
        "@@ -120,4 +4,5 @@",
        " a",
        "-b",
        "+B",
        " c",
        " d",
        "+e",
        "",
      ].join("\n"),
    );
    expect(patch?.rows).toEqual({ unified: 6, split: 5 });
    expect(patch?.changed).toEqual({ deletions: 1, additions: 2 });
  });

  it("writes a change's deletions before its additions, however the line diff ordered them", () => {
    const patch = comparePatch(
      { path: "a.ts", startLine: 1, lines: ["x", "y"] },
      { path: "a.ts", startLine: 1, lines: ["p", "q", "r"] },
    );
    const body = patch?.text.split("\n").slice(4, -1);
    expect(body).toEqual(["-x", "-y", "+p", "+q", "+r"]);
    expect(patch?.rows).toEqual({ unified: 5, split: 3 });
  });

  it("writes an empty side as git does, and draws nothing for two", () => {
    expect(
      comparePatch(
        { path: "a.ts", startLine: 7, lines: [] },
        { path: "b.ts", startLine: 1, lines: ["n"] },
      )?.text,
    ).toContain("@@ -6,0 +1,1 @@");
    expect(
      comparePatch(
        { path: "a.ts", startLine: 1, lines: [] },
        { path: "b.ts", startLine: 1, lines: [] },
      ),
    ).toBeNull();
  });

  it("parses back as the two ranges at their own numbers", () => {
    const figure = compareFigure(before, after);
    if (figure === null) {
      throw new Error("comparison did not draw");
    }
    const rows: string[] = [];
    walkFileLines(figure.fileDiff, (line) => {
      const source =
        line.side === "additions" ? figure.fileDiff.additionLines : figure.fileDiff.deletionLines;
      rows.push(
        `${line.side}:${line.kind}:${line.lineNumber}:${(source[line.index] ?? "").trimEnd()}`,
      );
    });
    expect(rows).toEqual([
      "deletions:context:120:a",
      "additions:context:4:a",
      "deletions:deletion:121:b",
      "additions:addition:5:B",
      "deletions:context:122:c",
      "deletions:context:123:d",
      "additions:context:6:c",
      "additions:context:7:d",
      "additions:addition:8:e",
    ]);
  });

  it("keys the parse by both places and both texts", () => {
    expect(compareCacheKey(before, after)).not.toBe(
      compareCacheKey(before, { ...after, lines: ["a", "B", "c", "d", "E"] }),
    );
    expect(compareCacheKey(before, after)).not.toBe(compareCacheKey(after, before));
  });
});

describe("compareColumns", () => {
  const style = {
    path: "src/Button.tsx",
    startLine: 8,
    lines: ["const s = {", "  color: 'red',", "};"],
  };
  const sheet = {
    path: "src/button.css",
    startLine: 1,
    lines: [".button {", "  color: red;", "}", ""],
  };

  function rowsOf(column: { fileDiff: PatchFile["fileDiff"] }): string[] {
    const rows: string[] = [];
    walkFileLines(column.fileDiff, (line) => {
      if (line.side === "additions") {
        const text = column.fileDiff.additionLines[line.index] ?? "";
        rows.push(`${line.kind}:${line.lineNumber}:${text.trimEnd()}`);
      }
    });
    return rows;
  }

  it("draws each side as context alone, numbered where its lines are from", () => {
    const columns = compareColumns(style, sheet);
    if (columns === null) {
      throw new Error("columns did not draw");
    }
    expect(rowsOf(columns.left)).toEqual([
      "context:8:const s = {",
      "context:9:  color: 'red',",
      "context:10:};",
    ]);
    expect(rowsOf(columns.right)).toEqual([
      "context:1:.button {",
      "context:2:  color: red;",
      "context:3:}",
      "context:4:",
    ]);
  });

  it("reserves the taller column's rows, and parses each under a key of its own", () => {
    const columns = compareColumns(style, sheet);
    expect(columns?.rows).toBe(4);
    expect(columns?.left.fileDiff.cacheKey).not.toBe(columns?.right.fileDiff.cacheKey);
    expect(columns?.left.fileDiff.cacheKey).toContain(compareCacheKey(style, sheet));
  });

  it("draws nothing when a side has no lines", () => {
    expect(compareColumns({ ...style, lines: [] }, sheet)).toBeNull();
  });
});

describe("focusSelection", () => {
  it("selects focused lines a slice holds, on the slice's side", () => {
    const slice = diffSlice(foo, span(10, 13));
    if (slice === null) {
      throw new Error("slice did not place");
    }
    expect(focusSelection(slice.fileDiff, "additions", { startLine: 11, endLine: 12 })).toEqual({
      start: 11,
      end: 12,
      side: "additions",
    });
    // A context line has a number on each side; the additions' is the one the range names.
    expect(focusSelection(slice.fileDiff, "additions", { startLine: 10, endLine: 10 })).toEqual({
      start: 10,
      end: 10,
      side: "additions",
    });
  });

  it("selects old-side numbers on a deletions slice", () => {
    const slice = diffSlice(foo, span(11, 12, "deletions"));
    if (slice === null) {
      throw new Error("slice did not place");
    }
    expect(focusSelection(slice.fileDiff, "deletions", { startLine: 11, endLine: 11 })).toEqual({
      start: 11,
      end: 11,
      side: "deletions",
    });
  });

  it("selects nothing for an end the figure does not hold — Pierre throws on such a range", () => {
    const slice = diffSlice(foo, span(10, 13));
    if (slice === null) {
      throw new Error("slice did not place");
    }
    expect(focusSelection(slice.fileDiff, "additions", { startLine: 12, endLine: 20 })).toBeNull();
    expect(focusSelection(slice.fileDiff, "additions", undefined)).toBeNull();
  });

  it("selects lines of an excerpt, which is context numbered from its first line", () => {
    const excerpt = headExcerpt(
      { repoPath: "/repo", ref: "main" },
      "a.ts",
      Array.from({ length: 40 }, (_, index) => `line ${index + 1}`).join("\n"),
      span(20, 30),
    );
    if (excerpt === null) {
      throw new Error("excerpt did not draw");
    }
    expect(focusSelection(excerpt.fileDiff, "additions", { startLine: 27, endLine: 27 })).toEqual({
      start: 27,
      end: 27,
      side: "additions",
    });
    expect(
      focusSelection(excerpt.fileDiff, "additions", { startLine: 31, endLine: 31 }),
    ).toBeNull();
  });
});
