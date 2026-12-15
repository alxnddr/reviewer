import type { Comment } from "../../../shared/review";

export type CommentLocation = Pick<Comment, "file" | "startLine" | "endLine">;

export function commentLocation(comment: CommentLocation): string {
  return comment.startLine === comment.endLine
    ? `${comment.file}:${comment.startLine}`
    : `${comment.file}:${comment.startLine}-${comment.endLine}`;
}
