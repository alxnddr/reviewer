import type { CommitSha } from "../../../shared/git";
import type { GitHubReviewThread, ThreadLines } from "../../../shared/github-ipc";
import { commentLocation } from "../../../shared/line-span";
import type { Comment, ReviewSide } from "../../../shared/review";
import { personName } from "./pull-request-activity";

export type OverlapThread = { label: string; author: string; url: string | null };

export type OverlapInput = {
  threads: readonly GitHubReviewThread[];
  comments: readonly Comment[];
  head: CommitSha | null;
  reviewedHead: CommitSha | null;
  me: string | null;
};

function sideOf(thread: GitHubReviewThread): ReviewSide {
  switch (thread.side) {
    case "LEFT":
      return "deletions";
    case "RIGHT":
      return "additions";
  }
}

function linesAtReview(
  thread: GitHubReviewThread,
  head: CommitSha | null,
  reviewedHead: CommitSha,
): ThreadLines | null {
  if (head === reviewedHead && thread.lines !== null) {
    return thread.lines;
  }
  return thread.original?.commit === reviewedHead ? thread.original.lines : null;
}

export function overlappingThreads(input: OverlapInput): OverlapThread[] {
  const { reviewedHead } = input;
  if (reviewedHead === null) {
    return [];
  }
  return input.threads.flatMap((thread) => {
    if (thread.resolved || thread.outdated) {
      return [];
    }
    const lines = linesAtReview(thread, input.head, reviewedHead);
    const side = sideOf(thread);
    const overlaps =
      lines !== null &&
      input.comments.some(
        (comment) =>
          comment.file === thread.path &&
          comment.side === side &&
          comment.startLine <= lines.end &&
          lines.start <= comment.endLine,
      );
    if (!overlaps) {
      return [];
    }
    return [
      {
        label: commentLocation({ file: thread.path, startLine: lines.start, endLine: lines.end }),
        author: personName(thread.author, thread.bot, input.me),
        url: thread.url,
      },
    ];
  });
}
