import { describe, expect, it } from "vitest";
import type { CodeViewLineSelection, DiffLineAnnotation } from "@pierre/diffs";
import type { Comment, ReviewAnchor } from "../review";
import { resolveAnchor } from "./anchor";
import {
  anchorFromLine,
  anchorFromRange,
  buildDiffItems,
  pickAddAnchor,
  reuseUnchangedItems,
  selectionRange,
  unplaceableComments,
  type CommentSlot,
  type CommentUiState,
  type DiffItemsInput,
  type DiffSlot,
} from "./comment-annotations";
import { NO_DISCARDS } from "../comment-discard";
import { RENAMES_PATCH, TWO_HUNKS_PATCH } from "./fixtures";
import { parsePatch } from "./patch";

const PATCH = [
  "diff --git a/src/foo.ts b/src/foo.ts",
  "index 1111111..2222222 100644",
  "--- a/src/foo.ts",
  "+++ b/src/foo.ts",
  "@@ -10,3 +10,5 @@",
  " ctx10",
  "-old11",
  "+new11",
  "+new12",
  "+new13",
  " ctx14",
  "",
].join("\n");

const FILES = parsePatch(PATCH, "test");

const RENAMED = parsePatch(RENAMES_PATCH, "test");

const NO_UI: CommentUiState = { editing: null, draft: null };

const PLAIN: Omit<DiffItemsInput, "files" | "comments" | "frozen"> = {
  ui: { editing: null, draft: null },
  diffStyle: "unified",
  collapsedPaths: new Set(),
  discards: NO_DISCARDS,
  movedBlocks: [],
};

function comment(overrides: Partial<Comment> = {}): Comment {
  return {
    file: "src/foo.ts",
    side: "additions",
    startLine: 11,
    endLine: 13,
    body: "look here",
    id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    ...overrides,
  };
}

function annotationsOf(comments: Comment[], ui: CommentUiState = NO_UI) {
  const [item] = buildDiffItems({ ...PLAIN, files: FILES, comments, ui, frozen: false });
  return { item, annotations: item?.annotations ?? [] };
}

function annotationsOfFile(
  items: ReturnType<typeof buildDiffItems>,
  path: string,
): DiffLineAnnotation<DiffSlot>[] {
  return items.find((item) => item.id === path)?.annotations ?? [];
}

describe("buildDiffItems", () => {
  it("places a covered comment on its resolved {side, lineNumber}", () => {
    const { annotations } = annotationsOf([comment()]);
    expect(annotations).toHaveLength(1);
    expect(annotations[0]?.side).toBe("additions");
    expect(annotations[0]?.lineNumber).toBe(11);
    const slot = annotations[0]?.metadata as Extract<CommentSlot, { kind: "comment" }>;
    expect(slot.kind).toBe("comment");
    expect(slot.outdated).toBe(false);
  });

  it("pins a comment whose range no longer matches the diff to the file header (lineNumber 0), not dropped or misplaced", () => {
    const drifted = comment({ startLine: 90, endLine: 90 });
    const { annotations } = annotationsOf([drifted]);
    expect(annotations).toHaveLength(1);
    expect(annotations[0]?.lineNumber).toBe(0);
    const slot = annotations[0]?.metadata as Extract<CommentSlot, { kind: "comment" }>;
    expect(slot.outdated).toBe(true);
    expect(slot.comment.startLine).toBe(90);
  });

  it("places every anchor on its authored line against a frozen embedded patch, never outdated", () => {
    const wouldDrift = comment({ startLine: 90, endLine: 90 });
    const [item] = buildDiffItems({ ...PLAIN, files: FILES, comments: [wouldDrift], frozen: true });
    const annotations = item?.annotations ?? [];
    expect(annotations[0]?.lineNumber).toBe(90);
    const slot = annotations[0]?.metadata as Extract<CommentSlot, { kind: "comment" }>;
    expect(slot.outdated).toBe(false);
  });

  it("keeps the authored side when pinning an outdated deletion-side comment", () => {
    const drifted = comment({ side: "deletions", startLine: 90, endLine: 90 });
    const { annotations } = annotationsOf([drifted]);
    expect(annotations[0]?.side).toBe("deletions");
    expect(annotations[0]?.lineNumber).toBe(0);
    const slot = annotations[0]?.metadata as Extract<CommentSlot, { kind: "comment" }>;
    expect(slot.outdated).toBe(true);
  });

  it("emits no annotation for a comment whose file is absent from the diff", () => {
    const items = buildDiffItems({
      ...PLAIN,
      files: FILES,
      comments: [comment({ file: "src/gone.ts" })],
      frozen: false,
    });
    expect(items).toHaveLength(1);
    expect(items[0]?.annotations).toHaveLength(0);
  });

  it("hosts a comment authored before a rename on the renamed file, on its old-file line", () => {
    const authored = comment({
      file: "src/old-edit.txt",
      side: "deletions",
      startLine: 2,
      endLine: 2,
    });
    const items = buildDiffItems({ ...PLAIN, files: RENAMED, comments: [authored], frozen: false });
    const edited = annotationsOfFile(items, "src/edit.txt");
    expect(edited).toHaveLength(1);
    expect(edited[0]?.lineNumber).toBe(2);
    const slot = edited[0]?.metadata as Extract<CommentSlot, { kind: "comment" }>;
    expect(slot.outdated).toBe(false);
    expect(annotationsOfFile(items, "src/pure.txt")).toHaveLength(0);
  });

  it("hosts a comment authored before a pure rename at the renamed file's header", () => {
    const authored = comment({ file: "src/old-pure.txt", startLine: 2, endLine: 2 });
    const items = buildDiffItems({ ...PLAIN, files: RENAMED, comments: [authored], frozen: false });
    const renamed = annotationsOfFile(items, "src/pure.txt");
    expect(renamed).toHaveLength(1);
    expect(renamed[0]?.lineNumber).toBe(0);
    const slot = renamed[0]?.metadata as Extract<CommentSlot, { kind: "comment" }>;
    expect(slot.outdated).toBe(true);
  });

  it("still marks a comment outdated when its content moved within the renamed file", () => {
    const moved = comment({
      file: "src/old-edit.txt",
      side: "additions",
      startLine: 90,
      endLine: 90,
    });
    const items = buildDiffItems({ ...PLAIN, files: RENAMED, comments: [moved], frozen: false });
    const edited = annotationsOfFile(items, "src/edit.txt");
    expect(edited).toHaveLength(1);
    const slot = edited[0]?.metadata as Extract<CommentSlot, { kind: "comment" }>;
    expect(slot.outdated).toBe(true);
  });

  it("gives a contested path to the file that carries it now, not the one renamed away from it", () => {
    const collision = [
      "diff --git a/src/shared.txt b/src/moved.txt",
      "similarity index 100%",
      "rename from src/shared.txt",
      "rename to src/moved.txt",
      "diff --git a/src/shared.txt b/src/shared.txt",
      "new file mode 100644",
      "index 0000000..1111111",
      "--- /dev/null",
      "+++ b/src/shared.txt",
      "@@ -0,0 +1,2 @@",
      "+fresh line1",
      "+fresh line2",
      "",
    ].join("\n");
    const authored = comment({ file: "src/shared.txt", startLine: 1, endLine: 1 });
    const items = buildDiffItems({
      ...PLAIN,
      files: parsePatch(collision, "test"),
      comments: [authored],
      frozen: false,
    });
    expect(annotationsOfFile(items, "src/moved.txt")).toHaveLength(0);
    expect(annotationsOfFile(items, "src/shared.txt")).toHaveLength(1);
  });

  it("stacks multiple comments anchored to the same line", () => {
    const first = comment({ id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" });
    const second = comment({ id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", body: "and here" });
    const { annotations } = annotationsOf([first, second]);
    expect(annotations).toHaveLength(2);
  });

  it("bumps the item version when a comment body is edited", () => {
    const before = annotationsOf([comment()]).item?.version;
    const after = annotationsOf([comment({ body: "revised" })]).item?.version;
    expect(after).not.toBe(before);
  });

  it("bumps the item version when a comment's postable is written or edited", () => {
    const none = annotationsOf([comment()]).item?.version;
    const written = annotationsOf([comment({ postable: "for the author" })]).item?.version;
    const edited = annotationsOf([comment({ postable: "for the author, kindly" })]).item?.version;
    expect(new Set([none, written, edited]).size).toBe(3);
  });

  it("bumps the item version when a comment opens for editing, and says which field", () => {
    const target = comment();
    const idle = annotationsOf([target]).item?.version;
    const slotFor = (field: "body" | "postable") => {
      const { item, annotations } = annotationsOf([target], {
        editing: { commentId: target.id, field },
        draft: null,
      });
      const slot = annotations[0]?.metadata as Extract<CommentSlot, { kind: "comment" }>;
      return { version: item?.version, editing: slot.editing };
    };
    expect(new Set([idle, slotFor("body").version, slotFor("postable").version]).size).toBe(3);
    expect(slotFor("body").editing).toBe("body");
    expect(slotFor("postable").editing).toBe("postable");
  });

  it("adds a draft annotation on its file at the picked line and bumps the version", () => {
    const idle = annotationsOf([]).item?.version;
    const ui: CommentUiState = {
      editing: null,
      draft: {
        fileId: "src/foo.ts",
        anchor: { file: "src/foo.ts", side: "additions", startLine: 12, endLine: 12 },
      },
    };
    const { item, annotations } = annotationsOf([], ui);
    expect(annotations).toHaveLength(1);
    expect(annotations[0]?.lineNumber).toBe(12);
    expect(annotations[0]?.metadata.kind).toBe("draft");
    expect(item?.version).not.toBe(idle);
  });

  it("keeps a draft off files other than the one it was opened on", () => {
    const ui: CommentUiState = {
      editing: null,
      draft: {
        fileId: "src/other.ts",
        anchor: { file: "src/other.ts", side: "additions", startLine: 3, endLine: 3 },
      },
    };
    const { annotations } = annotationsOf([], ui);
    expect(annotations).toHaveLength(0);
  });
});

describe("anchorFromLine", () => {
  it("makes a single-line anchor on the hovered side", () => {
    expect(anchorFromLine("src/foo.ts", 12, "deletions")).toEqual({
      file: "src/foo.ts",
      side: "deletions",
      startLine: 12,
      endLine: 12,
    });
  });

  it("rejects a non-positive line that could never be a real gutter row", () => {
    expect(anchorFromLine("src/foo.ts", 0, "additions")).toBeNull();
  });
});

describe("anchorFromRange", () => {
  it("spans startLine..endLine on the given side", () => {
    expect(anchorFromRange("src/foo.ts", 11, 13, "additions")).toEqual({
      file: "src/foo.ts",
      side: "additions",
      startLine: 11,
      endLine: 13,
    });
  });

  it("orders a bottom-up drag so startLine is always the lower line", () => {
    expect(anchorFromRange("src/foo.ts", 13, 11, "additions")).toEqual({
      file: "src/foo.ts",
      side: "additions",
      startLine: 11,
      endLine: 13,
    });
  });

  it("rejects a non-positive endpoint", () => {
    expect(anchorFromRange("src/foo.ts", 0, 13, "additions")).toBeNull();
  });
});

describe("selectionRange", () => {
  function selection(range: CodeViewLineSelection["range"]): CodeViewLineSelection {
    return { id: "src/foo.ts", range };
  }

  it("normalizes a multi-line single-side selection to a range on its file", () => {
    expect(
      selectionRange(selection({ start: 11, end: 13, side: "additions" }), "src/foo.ts"),
    ).toEqual({ startLine: 11, endLine: 13, side: "additions" });
  });

  it("orders a bottom-up drag, which Pierre reports as anchor → current", () => {
    expect(
      selectionRange(selection({ start: 13, end: 11, side: "additions" }), "src/foo.ts"),
    ).toEqual({ startLine: 11, endLine: 13, side: "additions" });
  });

  it("returns null for a selection on a different file", () => {
    expect(
      selectionRange(selection({ start: 11, end: 13, side: "additions" }), "src/other.ts"),
    ).toBeNull();
  });

  it("returns null for a collapsed single-line selection so a plain click keeps the hover path", () => {
    expect(
      selectionRange(selection({ start: 11, end: 11, side: "additions" }), "src/foo.ts"),
    ).toBeNull();
  });

  it("returns null for a cross-column selection with no single side to anchor on", () => {
    expect(
      selectionRange(
        selection({ start: 11, end: 13, side: "additions", endSide: "deletions" }),
        "src/foo.ts",
      ),
    ).toBeNull();
  });

  it("returns null for a sideless selection", () => {
    expect(selectionRange(selection({ start: 11, end: 13 }), "src/foo.ts")).toBeNull();
  });

  it("returns null when nothing is selected", () => {
    expect(selectionRange(null, "src/foo.ts")).toBeNull();
  });
});

describe("pickAddAnchor", () => {
  function selection(range: CodeViewLineSelection["range"]): CodeViewLineSelection {
    return { id: "src/foo.ts", range };
  }
  const dragged = selection({ start: 11, end: 13, side: "additions" });
  const hunks = FILES[0]?.fileDiff.hunks ?? [];

  it("commits the drag range when the clicked + sits inside it", () => {
    const anchor = pickAddAnchor(
      "src/foo.ts",
      { lineNumber: 13, side: "additions" },
      dragged,
      hunks,
    );
    expect(anchor).toEqual({ file: "src/foo.ts", side: "additions", startLine: 11, endLine: 13 });
  });

  it("commits the drag range for a + placed from the selection (no hovered line)", () => {
    const anchor = pickAddAnchor("src/foo.ts", null, dragged, hunks);
    expect(anchor).toEqual({ file: "src/foo.ts", side: "additions", startLine: 11, endLine: 13 });
  });

  it("adds on the hovered line, not a stale selection, when the + is outside the range", () => {
    const anchor = pickAddAnchor(
      "src/foo.ts",
      { lineNumber: 30, side: "additions" },
      dragged,
      hunks,
    );
    expect(anchor).toEqual({ file: "src/foo.ts", side: "additions", startLine: 30, endLine: 30 });
  });

  it("ignores a selection on the opposite side of the hovered +", () => {
    const anchor = pickAddAnchor(
      "src/foo.ts",
      { lineNumber: 12, side: "deletions" },
      dragged,
      hunks,
    );
    expect(anchor).toEqual({ file: "src/foo.ts", side: "deletions", startLine: 12, endLine: 12 });
  });

  it("adds a single line when nothing is selected", () => {
    const anchor = pickAddAnchor("src/foo.ts", { lineNumber: 12, side: "additions" }, null, hunks);
    expect(anchor).toEqual({ file: "src/foo.ts", side: "additions", startLine: 12, endLine: 12 });
  });

  it("is null with neither a hovered line nor a usable selection", () => {
    expect(pickAddAnchor("src/foo.ts", null, null, hunks)).toBeNull();
  });

  it("commits the whole range when one hunk already covers it", () => {
    const wholeHunk = selection({ start: 10, end: 14, side: "additions" });
    const anchor = pickAddAnchor(
      "src/foo.ts",
      { lineNumber: 12, side: "additions" },
      wholeHunk,
      hunks,
    );
    expect(anchor).toEqual({ file: "src/foo.ts", side: "additions", startLine: 10, endLine: 14 });
  });
});

describe("pickAddAnchor across a hunk boundary", () => {
  const [twoHunks] = parsePatch(TWO_HUNKS_PATCH, "test");
  const path = "src/two-hunks.txt";
  const hunks = twoHunks?.fileDiff.hunks ?? [];
  const across: CodeViewLineSelection = {
    id: path,
    range: { start: 5, end: 28, side: "additions" },
  };

  function places(anchor: ReviewAnchor | null): boolean {
    return (
      anchor !== null &&
      resolveAnchor(anchor, { kind: "derived", file: twoHunks?.fileDiff ?? null }).status ===
        "placed"
    );
  }

  it("clamps to the first hunk when the + is clicked in it", () => {
    const anchor = pickAddAnchor(path, { lineNumber: 5, side: "additions" }, across, hunks);
    expect(anchor).toEqual({ file: path, side: "additions", startLine: 5, endLine: 6 });
    expect(places(anchor)).toBe(true);
  });

  it("clamps to the second hunk when the + is clicked in it", () => {
    const anchor = pickAddAnchor(path, { lineNumber: 28, side: "additions" }, across, hunks);
    expect(anchor).toEqual({ file: path, side: "additions", startLine: 27, endLine: 28 });
    expect(places(anchor)).toBe(true);
  });

  it("clamps to the hunk the range starts in for a + placed from the selection", () => {
    const anchor = pickAddAnchor(path, null, across, hunks);
    expect(anchor).toEqual({ file: path, side: "additions", startLine: 5, endLine: 6 });
    expect(places(anchor)).toBe(true);
  });

  it("clamps a deletions-side drag against the old-file hunk lines", () => {
    const onDeletions: CodeViewLineSelection = {
      id: path,
      range: { start: 4, end: 30, side: "deletions" },
    };
    const anchor = pickAddAnchor(path, { lineNumber: 29, side: "deletions" }, onDeletions, hunks);
    expect(anchor).toEqual({ file: path, side: "deletions", startLine: 27, endLine: 30 });
    expect(places(anchor)).toBe(true);
  });

  it("clamps a bottom-up drag, whose endpoints Pierre reports reversed", () => {
    const upwards: CodeViewLineSelection = {
      id: path,
      range: { start: 28, end: 5, side: "additions" },
    };
    expect(pickAddAnchor(path, { lineNumber: 28, side: "additions" }, upwards, hunks)).toEqual({
      file: path,
      side: "additions",
      startLine: 27,
      endLine: 28,
    });
    expect(pickAddAnchor(path, null, upwards, hunks)).toEqual({
      file: path,
      side: "additions",
      startLine: 5,
      endLine: 6,
    });
  });

  it("leaves the range as picked when the clicked line belongs to no hunk", () => {
    const anchor = pickAddAnchor(path, { lineNumber: 15, side: "additions" }, across, hunks);
    expect(anchor).toEqual({ file: path, side: "additions", startLine: 5, endLine: 28 });
    expect(places(anchor)).toBe(false);
  });

  it("commits the range as picked for a file with no hunks at all", () => {
    expect(pickAddAnchor(path, { lineNumber: 5, side: "additions" }, across, [])).toEqual({
      file: path,
      side: "additions",
      startLine: 5,
      endLine: 28,
    });
  });

  it("clamps a drag that swallows a whole hunk down to the one it was committed from", () => {
    const wide: CodeViewLineSelection = {
      id: path,
      range: { start: 2, end: 33, side: "additions" },
    };
    const anchor = pickAddAnchor(path, { lineNumber: 30, side: "additions" }, wide, hunks);
    expect(anchor).toEqual({ file: path, side: "additions", startLine: 27, endLine: 33 });
    expect(places(anchor)).toBe(true);
  });
});

describe("unplaceableComments", () => {
  it("derives the comments whose file is absent from the diff, keeping present ones off the list", () => {
    const placed = comment({ file: "src/foo.ts" });
    const stranded = comment({ id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", file: "src/gone.ts" });
    expect(unplaceableComments(FILES, [placed, stranded])).toEqual([stranded]);
  });

  it("is empty when every comment's file is in the diff", () => {
    expect(unplaceableComments(FILES, [comment()])).toEqual([]);
  });

  it("does not strand a comment whose file was renamed out from under it", () => {
    const beforeRename = comment({ file: "src/old-edit.txt" });
    const beforePureRename = comment({
      id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
      file: "src/old-pure.txt",
    });
    const stranded = comment({ id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", file: "src/gone.ts" });
    expect(unplaceableComments(RENAMED, [beforeRename, beforePureRename, stranded])).toEqual([
      stranded,
    ]);
  });
});

describe("reuseUnchangedItems", () => {
  const files = parsePatch(TWO_HUNKS_PATCH + PATCH, "test");

  it("hands back the previous list when a rebuild changed nothing", () => {
    const comments = [comment()];
    const first = buildDiffItems({ ...PLAIN, files, comments, frozen: false });
    const again = buildDiffItems({ ...PLAIN, files, comments: [...comments], frozen: false });
    expect(reuseUnchangedItems(first, again)).toBe(first);
  });

  it("replaces only the item whose comment was edited", () => {
    const first = buildDiffItems({ ...PLAIN, files, comments: [comment()], frozen: false });
    const edited = buildDiffItems({
      ...PLAIN,
      files,
      comments: [comment({ body: "look again" })],
      frozen: false,
    });
    const merged = reuseUnchangedItems(first, edited);
    expect(merged).not.toBe(first);
    for (const [index, item] of merged.entries()) {
      expect(item === first[index]).toBe(item.id !== "src/foo.ts");
    }
  });
});
