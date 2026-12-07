import { describe, expect, it } from "vitest";
import { MULTI_STATUS_PATCH } from "../../../shared/diff/fixtures";
import { parsePatch } from "../../../shared/diff/patch";
import type { Comment } from "../../../shared/review";
import { gitHubTargetFor } from "./open-on-github";

// Which file and lines ⇧G sends to GitHub. The opening itself is a `window.open` and is not
// tested here (no DOM); the choice of target is the part a reader would notice going wrong.

// oldname.txt → newname.txt is a rename in the fixture.
const FILES = parsePatch(MULTI_STATUS_PATCH, "open-on-github");

const COMMENT: Comment = {
  id: "c1",
  file: "oldname.txt",
  side: "additions",
  startLine: 2,
  endLine: 4,
  body: "here",
};

describe("gitHubTargetFor", () => {
  it("takes the focused comment's lines, under the name GitHub's diff gives its file", () => {
    expect(
      gitHubTargetFor({
        selectedFilePath: "added.txt",
        activeCommentId: "c1",
        comments: [COMMENT],
        reviewedFiles: FILES,
      }),
    ).toEqual({ path: "newname.txt", lines: { side: "additions", startLine: 2, endLine: 4 } });
  });

  it("keeps the authored name when the screen cannot vouch for the reviewed diff", () => {
    expect(
      gitHubTargetFor({
        selectedFilePath: null,
        activeCommentId: "c1",
        comments: [COMMENT],
        reviewedFiles: null,
      })?.path,
    ).toBe("oldname.txt");
  });

  it("takes the focused file, with no line, when no comment is focused", () => {
    expect(
      gitHubTargetFor({
        selectedFilePath: "added.txt",
        activeCommentId: null,
        comments: [COMMENT],
        reviewedFiles: FILES,
      }),
    ).toEqual({ path: "added.txt", lines: null });
  });

  it("has nothing to open with nothing focused, or a focus on a comment that is gone", () => {
    const view = { selectedFilePath: null, comments: [COMMENT], reviewedFiles: FILES };
    expect(gitHubTargetFor({ ...view, activeCommentId: null })).toBeNull();
    expect(gitHubTargetFor({ ...view, activeCommentId: "gone" })).toBeNull();
  });
});
