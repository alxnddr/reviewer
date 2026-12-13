import { describe, expect, it } from "vitest";
import { ANALYSIS_CACHE_KEY, parsePatch, type PatchFile } from "../shared/diff/patch";
import type { AnchorSpan } from "../shared/review";
import { carryAdditions, carryDeletions } from "./review-carry";

// Carrying a finding by where its lines went, over hand-written diffs of one file whose lines read
// `l1`, `l2`, …: each diff is the smallest one git would write for the edit the test names.

const files = (patch: string): PatchFile[] => parsePatch(patch, ANALYSIS_CACHE_KEY);

const at = (file: string, startLine: number, endLine: number): AnchorSpan => ({
  file,
  side: "additions",
  startLine,
  endLine,
});

const deletionsAt = (file: string, startLine: number, endLine: number): AnchorSpan => ({
  file,
  side: "deletions",
  startLine,
  endLine,
});

const header = (from: string, to: string): string =>
  `diff --git a/${from} b/${to}\nindex 1111111..2222222 100644\n--- a/${from}\n+++ b/${to}\n`;

/** Three lines written above `l1`. */
const INSERTED_ON_TOP = `${header("a.ts", "a.ts")}@@ -1,3 +1,6 @@
+n1
+n2
+n3
 l1
 l2
 l3
`;

/** `l13` rewritten. */
const LINE_13_EDITED = `${header("a.ts", "a.ts")}@@ -10,7 +10,7 @@
 l10
 l11
 l12
-l13
+L13
 l14
 l15
 l16
`;

/** `l12` to `l14` deleted, nothing written in their place. */
const LINES_12_TO_14_DELETED = `${header("a.ts", "a.ts")}@@ -9,9 +9,6 @@
 l9
 l10
 l11
-l12
-l13
-l14
 l15
 l16
 l17
`;

/** One line written between `l12` and `l13`. */
const INSERTED_AFTER_12 = `${header("a.ts", "a.ts")}@@ -10,6 +10,7 @@
 l10
 l11
 l12
+x
 l13
 l14
 l15
`;

/** `l12` to `l14` replaced by two other lines. */
const LINES_12_TO_14_REPLACED = `${header("a.ts", "a.ts")}@@ -9,9 +9,8 @@
 l9
 l10
 l11
-l12
-l13
-l14
+r1
+r2
 l15
 l16
 l17
`;

const FILE_DELETED = `diff --git a/a.ts b/a.ts
deleted file mode 100644
index 1111111..0000000
--- a/a.ts
+++ /dev/null
@@ -1,3 +0,0 @@
-l1
-l2
-l3
`;

const RENAMED = `diff --git a/a.ts b/b.ts
similarity index 100%
rename from a.ts
rename to b.ts
`;

/** Renamed, and one line written above `l1` on the way. */
const RENAMED_AND_INSERTED = `diff --git a/a.ts b/b.ts
similarity index 90%
rename from a.ts
rename to b.ts
index 1111111..2222222 100644
--- a/a.ts
+++ b/b.ts
@@ -1,3 +1,4 @@
+n0
 l1
 l2
 l3
`;

const OTHER_FILE_EDITED = `${header("other.ts", "other.ts")}@@ -1,1 +1,1 @@
-x
+y
`;

describe("carryAdditions", () => {
  it("leaves a finding where it was when the diff since never touches its file", () => {
    expect(carryAdditions(at("a.ts", 12, 14), files(OTHER_FILE_EDITED))).toEqual({
      status: "unchanged",
      to: at("a.ts", 12, 14),
      moved: 0,
    });
  });

  it("moves an untouched finding down by the lines written above it", () => {
    expect(carryAdditions(at("a.ts", 12, 14), files(INSERTED_ON_TOP))).toEqual({
      status: "unchanged",
      to: at("a.ts", 15, 17),
      moved: 3,
    });
  });

  it("moves an untouched finding up by the lines deleted above it", () => {
    expect(carryAdditions(at("a.ts", 15, 16), files(LINES_12_TO_14_DELETED))).toEqual({
      status: "unchanged",
      to: at("a.ts", 12, 13),
      moved: -3,
    });
  });

  it("calls a finding changed when one of its lines was edited, over what stands there now", () => {
    expect(carryAdditions(at("a.ts", 12, 14), files(LINE_13_EDITED))).toEqual({
      status: "changed",
      to: at("a.ts", 12, 14),
    });
  });

  it("calls a finding changed when a line was written between two of its lines", () => {
    expect(carryAdditions(at("a.ts", 12, 14), files(INSERTED_AFTER_12))).toEqual({
      status: "changed",
      to: at("a.ts", 12, 15),
    });
  });

  it("does not count a line written just above a finding as written inside it", () => {
    expect(carryAdditions(at("a.ts", 13, 14), files(INSERTED_AFTER_12))).toEqual({
      status: "unchanged",
      to: at("a.ts", 14, 15),
      moved: 1,
    });
  });

  it("calls a finding changed, over the new lines, when all of its lines were replaced", () => {
    expect(carryAdditions(at("a.ts", 12, 14), files(LINES_12_TO_14_REPLACED))).toEqual({
      status: "changed",
      to: at("a.ts", 12, 13),
    });
  });

  it("calls a finding changed over the lines left when some of it was deleted", () => {
    expect(carryAdditions(at("a.ts", 14, 16), files(LINES_12_TO_14_DELETED))).toEqual({
      status: "changed",
      to: at("a.ts", 12, 13),
    });
  });

  it("calls a finding gone when every line of it was deleted and nothing written there", () => {
    expect(carryAdditions(at("a.ts", 12, 14), files(LINES_12_TO_14_DELETED))).toEqual({
      status: "gone",
      why: "linesRemoved",
    });
  });

  it("calls a finding gone when its file was deleted", () => {
    expect(carryAdditions(at("a.ts", 2, 3), files(FILE_DELETED))).toEqual({
      status: "gone",
      why: "fileDeleted",
    });
  });

  it("follows a renamed file to its new path", () => {
    expect(carryAdditions(at("a.ts", 12, 14), files(RENAMED))).toEqual({
      status: "unchanged",
      to: at("b.ts", 12, 14),
      moved: 0,
    });
  });

  it("follows a renamed file and the lines written above the finding on the way", () => {
    expect(carryAdditions(at("a.ts", 12, 14), files(RENAMED_AND_INSERTED))).toEqual({
      status: "unchanged",
      to: at("b.ts", 13, 15),
      moved: 1,
    });
  });
});

/** The review's range: the change deletes `l6`. */
const RANGE_DELETES_6 = `${header("a.ts", "a.ts")}@@ -4,5 +4,4 @@
 l4
 l5
-l6
 l7
 l8
`;

/** A range that still changes the file, but no longer deletes `l6`. */
const RANGE_ADDS_ELSEWHERE = `${header("a.ts", "a.ts")}@@ -14,4 +14,5 @@
 l14
 l15
+new
 l16
 l17
`;

/** A range that deletes line 6, whose text in the base is something else now. */
const RANGE_DELETES_OTHER_6 = `${header("a.ts", "a.ts")}@@ -4,5 +4,4 @@
 l4
 l5
-L6
 l7
 l8
`;

describe("carryDeletions", () => {
  it("leaves a finding on lines the change still deletes, with the same text", () => {
    expect(
      carryDeletions(deletionsAt("a.ts", 6, 6), files(RANGE_DELETES_6), files(RANGE_DELETES_6)),
    ).toEqual({ status: "unchanged", to: deletionsAt("a.ts", 6, 6), moved: 0 });
  });

  it("calls a finding gone when the change no longer deletes its lines", () => {
    expect(
      carryDeletions(
        deletionsAt("a.ts", 6, 6),
        files(RANGE_DELETES_6),
        files(RANGE_ADDS_ELSEWHERE),
      ),
    ).toEqual({ status: "gone", why: "noLongerDeleted" });
  });

  it("calls a finding gone when the change no longer touches its file", () => {
    expect(
      carryDeletions(deletionsAt("a.ts", 6, 6), files(RANGE_DELETES_6), files(OTHER_FILE_EDITED)),
    ).toEqual({ status: "gone", why: "fileNotChanged" });
  });

  it("calls a finding changed when its line is still deleted but reads differently", () => {
    expect(
      carryDeletions(
        deletionsAt("a.ts", 6, 6),
        files(RANGE_DELETES_6),
        files(RANGE_DELETES_OTHER_6),
      ),
    ).toEqual({ status: "changed", to: deletionsAt("a.ts", 6, 6) });
  });
});
