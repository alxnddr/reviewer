import { describe, expect, it } from "vitest";
import {
  MULTI_STATUS_PATCH,
  ONE_HUNK_PATCH,
  RENAMES_PATCH,
  TWO_FILE_PATCH,
  TWO_HUNKS_PATCH,
} from "../src/shared/diff/fixtures";
import { changedLineUniverseWithLines } from "../src/tools/review-coverage";
import {
  fileStats,
  numberedLines,
  numberedLinesAt,
  patchSections,
  selectFiles,
  statLines,
  type FileStat,
} from "./diff-views";

describe("numberedLines", () => {
  it("puts each line's old and new number in a gutter, and each hunk's extent in its @@ line", () => {
    expect(numberedLines(ONE_HUNK_PATCH)).toEqual([
      "file src/foo.ts (modified)",
      "@@ old 8-14 new 8-16 @@ ctx7",
      " 8  8  ctx8",
      " 9  9  ctx9",
      "10 10  ctx10",
      "11    -old11",
      "   11 +new11",
      "   12 +new12",
      "   13 +new13",
      "12 14  ctx12",
      "13 15  ctx13",
      "14 16  ctx14",
    ]);
  });

  it("names every file as a place does, and says why a file has no lines to number", () => {
    expect(numberedLines(MULTI_STATUS_PATCH)).toEqual([
      "file added.txt (added)",
      "@@ new 1-2 @@",
      "  1 +brand new file",
      "  2 +with two lines",
      "",
      "file doomed.txt (deleted)",
      "@@ old 1-2 @@",
      "1   -to be deleted",
      "2   -line2",
      "",
      "file greet.ts (modified)",
      "@@ old 1-3 new 1-7 @@",
      "1 1  export function greet(name: string): string {",
      "2   -  return `hello ${name}`;",
      "  2 +  return `hi ${name}`;",
      "  3 +}",
      "  4 +",
      "  5 +export function shout(name: string): string {",
      "  6 +  return greet(name).toUpperCase();",
      "3 7  }",
      "",
      "file img.png (modified), not coverable: binary",
      "",
      "file newname.txt (renamed from oldname.txt), not coverable: pure rename",
      "",
      "file notes.txt (modified)",
      "@@ old 1-5 new 1-6 @@",
      "1 1  a",
      "2   -b",
      "  2 +B",
      "3 3  c",
      "4 4  d",
      "5 5  e",
      "  6 +f",
    ]);
  });

  it("prints exactly the numbers --lines prints, row for row", () => {
    // The gutter is a rendering of `hunkLines`, not a second numbering: each row opens with the
    // walk's own `old` and `new`, in the file's column width, in the walk's order.
    for (const patch of [MULTI_STATUS_PATCH, TWO_HUNKS_PATCH, RENAMES_PATCH]) {
      const gutters = changedLineUniverseWithLines(patch).flatMap((file) => {
        const rows = file.hunkLines.flatMap((hunk) => hunk.lines);
        const numbers = rows.flatMap((row) => [row.old ?? 0, row.new ?? 0]);
        const width = String(Math.max(0, ...numbers)).length;
        const cell = (value: number | null): string =>
          value === null ? " ".repeat(width) : String(value).padStart(width);
        return rows.map((row) => `${cell(row.old)} ${cell(row.new)} `);
      });
      const rows = numberedLines(patch).filter(
        (line) => line !== "" && !line.startsWith("file ") && !line.startsWith("@@ "),
      );
      expect(rows.map((row, at) => row.slice(0, gutters[at]?.length))).toEqual(gutters);
    }
  });
});

describe("numberedLinesAt", () => {
  const file = "src/two-hunks.txt";

  it("keeps only the hunks with rows near the place, under their headers", () => {
    expect(
      numberedLinesAt(TWO_HUNKS_PATCH, {
        file,
        span: { side: "additions", startLine: 2, endLine: 3 },
      }),
    ).toEqual({
      kind: "lines",
      lines: [
        `file ${file} (modified)`,
        "@@ old 1-6 new 1-6 @@",
        " 1  1  line1",
        " 2  2  line2",
        " 3    -line3",
        "    3 +line3 changed",
        " 4  4  line4",
        " 5  5  line5",
        " 6  6  line6",
      ],
    });
  });

  it("reads an old-side place by the old numbers, and answers noFile for a file not in the diff", () => {
    const at = numberedLinesAt(TWO_HUNKS_PATCH, {
      file,
      span: { side: "deletions", startLine: 30, endLine: 30 },
    });
    expect(at.kind === "lines" ? at.lines.slice(0, 2) : at).toEqual([
      `file ${file} (modified)`,
      "@@ old 27-33 new 27-33 @@ line26",
    ]);
    expect(
      numberedLinesAt(TWO_HUNKS_PATCH, {
        file: "nowhere.ts",
        span: { side: "additions", startLine: 1, endLine: 1 },
      }),
    ).toEqual({ kind: "noFile" });
  });

  it("answers noRows, with the hunks' spans on that side, for lines past the file's end or far from every hunk", () => {
    for (const startLine of [200, 17]) {
      expect(
        numberedLinesAt(TWO_HUNKS_PATCH, {
          file,
          span: { side: "additions", startLine, endLine: startLine },
        }),
      ).toEqual({ kind: "noRows", spans: ["1-6", "27-33"] });
    }
  });
});

describe("fileStats and statLines", () => {
  it("counts each file's changed lines and hunks, and says which no range can hold", () => {
    const expected: FileStat[] = [
      stat("added.txt", "added", 2, 0, 1),
      stat("doomed.txt", "deleted", 0, 2, 1),
      stat("greet.ts", "modified", 5, 1, 1),
      { ...stat("img.png", "modified", 0, 0, 0), coverable: false, reason: "binary" },
      {
        ...stat("newname.txt", "renamed", 0, 0, 0),
        previousPath: "oldname.txt",
        coverable: false,
        reason: "pureRename",
      },
      stat("notes.txt", "modified", 2, 1, 1),
    ];
    expect(fileStats(MULTI_STATUS_PATCH)).toEqual(expected);
  });

  it("prints one aligned line per file, then the totals", () => {
    expect(statLines(fileStats(MULTI_STATUS_PATCH))).toEqual([
      "A  +2  -0  1 hunk   added.txt",
      "D  +0  -2  1 hunk   doomed.txt",
      "M  +5  -1  1 hunk   greet.ts",
      "M  +0  -0  0 hunks  img.png (not coverable: binary)",
      "R  +0  -0  0 hunks  newname.txt (from oldname.txt, not coverable: pure rename)",
      "M  +2  -1  1 hunk   notes.txt",
      "6 files  +9 -4  4 hunks  2 not coverable",
    ]);
    expect(statLines(fileStats(TWO_HUNKS_PATCH))).toEqual([
      "M  +2  -2  2 hunks  src/two-hunks.txt",
      "1 file  +2 -2  2 hunks",
    ]);
  });
});

/** A coverable file's stat, unrenamed. */
function stat(
  file: string,
  status: FileStat["status"],
  added: number,
  removed: number,
  hunks: number,
): FileStat {
  return { file, previousPath: null, status, added, removed, hunks, coverable: true };
}

describe("selectFiles", () => {
  it("returns the patch untouched when no file is named", () => {
    expect(selectFiles(MULTI_STATUS_PATCH, [])).toEqual({ ok: true, patch: MULTI_STATUS_PATCH });
  });

  it("keeps the named files' bytes exactly as git wrote them, in the patch's order", () => {
    const bar = TWO_FILE_PATCH.slice(TWO_FILE_PATCH.indexOf("diff --git a/src/bar.ts"));
    expect(selectFiles(TWO_FILE_PATCH, ["src/bar.ts"])).toEqual({ ok: true, patch: bar });
    expect(selectFiles(TWO_FILE_PATCH, ["src/bar.ts", "src/foo.ts"])).toEqual({
      ok: true,
      patch: TWO_FILE_PATCH,
    });
  });

  it("finds a renamed file by the path it had before", () => {
    const edit = RENAMES_PATCH.slice(0, RENAMES_PATCH.indexOf("diff --git a/src/old-pure.txt"));
    expect(selectFiles(RENAMES_PATCH, ["src/old-edit.txt"])).toEqual({ ok: true, patch: edit });
    expect(selectFiles(RENAMES_PATCH, ["src/edit.txt"])).toEqual({ ok: true, patch: edit });
  });

  it("refuses every path that names no file, rather than printing nothing for it", () => {
    expect(selectFiles(TWO_FILE_PATCH, ["src/bar.ts", "src/nope.ts", "bar.ts"])).toEqual({
      ok: false,
      missing: ["src/nope.ts", "bar.ts"],
    });
  });
});

describe("patchSections", () => {
  it("cuts a git patch into one section per file that joins back into the patch", () => {
    const sections = patchSections(MULTI_STATUS_PATCH);
    expect(sections.map((section) => section.file.path)).toEqual([
      "added.txt",
      "doomed.txt",
      "greet.ts",
      "img.png",
      "newname.txt",
      "notes.txt",
    ]);
    expect(sections.map((section) => section.text).join("")).toBe(MULTI_STATUS_PATCH);
  });
});
