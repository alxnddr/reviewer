import type { FileDiffMetadata } from "@pierre/diffs";
import type { EditorChoice } from "../../../shared/contracts";
import { hunkSpan, walkFileLines } from "../../../shared/diff/walk";
import { filesByAnchorPath, type PatchFile } from "../../../shared/diff/patch";
import type { Comment, ReviewSide } from "../../../shared/review";

export function newFileLine(file: FileDiffMetadata, side: ReviewSide, line: number): number | null {
  if (side === "additions") {
    return line;
  }
  const hunk = file.hunks.find((candidate) => {
    const span = hunkSpan(candidate, "deletions");
    return span.start <= line && line <= span.end;
  });
  if (hunk === undefined) {
    return null;
  }
  let offset: number | null = null;
  let run = 0;
  let lastAddition = hunk.additionStart - 1;
  let answer: number | null = null;
  walkFileLines({ ...file, hunks: [hunk] }, (walked) => {
    if (walked.side === "deletions") {
      if (offset === null && walked.lineNumber === line) {
        offset = walked.kind === "context" ? run : 0;
      }
      run += 1;
      return true;
    }
    run = 0;
    if (offset !== null) {
      answer = walked.lineNumber + offset;
      return false;
    }
    lastAddition = walked.lineNumber;
    return true;
  });
  if (answer !== null) {
    return answer;
  }
  return offset === null ? null : Math.max(1, lastAddition + 1);
}

export function fileOpenLine(file: PatchFile): number | null {
  let first: number | null = null;
  walkFileLines(file.fileDiff, (walked) => {
    first = newFileLine(file.fileDiff, walked.side, walked.lineNumber);
    return false;
  });
  return first;
}

export function fileForPath(files: readonly PatchFile[], path: string): PatchFile | null {
  return filesByAnchorPath(files).get(path) ?? null;
}

export type EditorAvailability = "ready" | "frozen" | "noEditor" | "deleted";

export function repoEditorAvailability(input: {
  editor: EditorChoice;
  frozen: boolean;
}): Exclude<EditorAvailability, "deleted"> {
  if (input.frozen) {
    return "frozen";
  }
  return input.editor === "none" ? "noEditor" : "ready";
}

export function editorAvailability(input: {
  editor: EditorChoice;
  frozen: boolean;
  file: PatchFile | null;
}): EditorAvailability {
  const session = repoEditorAvailability(input);
  if (session !== "ready") {
    return session;
  }
  return input.file?.status === "deleted" ? "deleted" : "ready";
}

export type EditorTarget = { path: string; line?: number };

export function editorTargetFor(
  file: PatchFile,
  anchor: { side: ReviewSide; line: number } | null,
): EditorTarget {
  const line =
    anchor === null ? fileOpenLine(file) : newFileLine(file.fileDiff, anchor.side, anchor.line);
  return line === null ? { path: file.path } : { path: file.path, line };
}

export type EditorTargetView = {
  files: readonly PatchFile[] | null;
  selectedFilePath: string | null;
  activeCommentId: string | null;
  comments: readonly Comment[];
};

export function editorRequestFor(view: EditorTargetView): EditorTarget | null {
  if (view.files === null) {
    return null;
  }
  const comment =
    view.activeCommentId === null
      ? undefined
      : view.comments.find((candidate) => candidate.id === view.activeCommentId);
  if (comment !== undefined) {
    const file = fileForPath(view.files, comment.file);
    return file === null
      ? null
      : editorTargetFor(file, { side: comment.side, line: comment.startLine });
  }
  if (view.selectedFilePath === null) {
    return null;
  }
  const file = fileForPath(view.files, view.selectedFilePath);
  return file === null ? null : editorTargetFor(file, null);
}
