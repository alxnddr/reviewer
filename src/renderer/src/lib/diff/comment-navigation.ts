import type { Comment } from "../../../../shared/review";
import { filesByAnchorPath, type PatchFile } from "../../../../shared/diff/patch";
import { resolveAnchor } from "../../../../shared/diff/anchor";

export type CommentNavEntry = {
  comment: Comment;
  path: string;
  status: "placed" | "outdated" | "unplaceable";
  line: number | null;
};

export function orderedComments(
  files: readonly PatchFile[],
  comments: readonly Comment[],
  frozen: boolean,
): CommentNavEntry[] {
  const fileByPath = filesByAnchorPath(files);
  const fileIndex = new Map<string, number>();
  files.forEach((file, index) => {
    fileIndex.set(file.path, index);
  });

  const placeable: CommentNavEntry[] = [];
  const unplaceable: CommentNavEntry[] = [];
  for (const comment of comments) {
    const file = fileByPath.get(comment.file);
    if (file === undefined) {
      unplaceable.push({ comment, path: comment.file, status: "unplaceable", line: null });
      continue;
    }
    const resolution = resolveAnchor(
      comment,
      frozen ? { kind: "frozen" } : { kind: "derived", file: file.fileDiff },
    );
    placeable.push(
      resolution.status === "placed"
        ? { comment, path: file.path, status: "placed", line: resolution.line }
        : { comment, path: file.path, status: "outdated", line: null },
    );
  }

  placeable.sort((a, b) => {
    const fileDelta = (fileIndex.get(a.path) ?? 0) - (fileIndex.get(b.path) ?? 0);
    if (fileDelta !== 0) return fileDelta;
    const rankDelta = (a.status === "outdated" ? 0 : 1) - (b.status === "outdated" ? 0 : 1);
    if (rankDelta !== 0) return rankDelta;
    const lineDelta = (a.line ?? 0) - (b.line ?? 0);
    if (lineDelta !== 0) return lineDelta;
    return a.comment.startLine - b.comment.startLine;
  });
  unplaceable.sort((a, b) => {
    if (a.comment.file !== b.comment.file) {
      return a.comment.file < b.comment.file ? -1 : 1;
    }
    return a.comment.startLine - b.comment.startLine;
  });

  return [...placeable, ...unplaceable];
}

export function navigableEntries(entries: readonly CommentNavEntry[]): CommentNavEntry[] {
  return entries.filter((entry) => entry.status !== "unplaceable");
}

export function indexOfComment(entries: readonly CommentNavEntry[], commentId: string): number {
  return entries.findIndex((entry) => entry.comment.id === commentId);
}

export function commentCountsByFile(
  files: readonly PatchFile[],
  comments: readonly Comment[],
): Map<string, number> {
  const fileByPath = filesByAnchorPath(files);
  const counts = new Map<string, number>();
  for (const comment of comments) {
    const path = fileByPath.get(comment.file)?.path ?? comment.file;
    counts.set(path, (counts.get(path) ?? 0) + 1);
  }
  return counts;
}
