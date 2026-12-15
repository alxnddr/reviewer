import type { GitHubPostRecord } from "./github-posting";
import { fenceFor } from "./markdown-escape";
import { codeSpan } from "./postable-comment";
import type { ReviewArtifact, ReviewComment, ReviewOverview, ReviewVerdict } from "./review";
import type { DiscardRecord } from "./review-progress";
import { withoutUnshowable } from "./unshowable";

export type PostingRecordRead =
  | { kind: "none" }
  | { kind: "unreadable" }
  | { kind: "record"; record: GitHubPostRecord };

export type EarlierReview = {
  path: string;
  writtenAt: string;
  artifact: ReviewArtifact;
  textFrom: "artifact" | "openReview";
  comments: readonly ReviewComment[];
  overview: ReviewOverview | null;
  discards: Readonly<Record<string, DiscardRecord>>;
  posting: PostingRecordRead;
};

export type EarlierReviews =
  | { kind: "read"; reviews: readonly EarlierReview[] }
  | { kind: "unreadable" };

export function textFromWords(from: EarlierReview["textFrom"]): string {
  switch (from) {
    case "artifact":
      return "as the agent wrote it in the review file.";
    case "openReview":
      return "as the reader left it in the review, which is open in Reviewer.";
  }
}

export function commitsWords(artifact: ReviewArtifact): string {
  const base = codeSpan(oneLine(artifact.base));
  return artifact.reviewedHead === undefined
    ? `from ${base} to ${codeSpan(oneLine(artifact.head))}. This review records no commit for its head (an older Reviewer wrote it), so which commit that was is not known.`
    : `from ${base} to ${codeSpan(artifact.reviewedHead)}. The line numbers in its findings count lines at those commits.`;
}

export function verdictWords(verdict: ReviewVerdict): string {
  switch (verdict) {
    case "ready":
      return "ready: should land as it stands.";
    case "caution":
      return "caution: can land once the comments are read.";
    case "blocked":
      return "blocked: something has to change first.";
  }
}

export function whereWords(comment: ReviewComment): string {
  const lines =
    comment.startLine === comment.endLine
      ? `line ${comment.startLine}`
      : `lines ${comment.startLine}-${comment.endLine}`;
  const side = comment.side === "deletions" ? " of the file before the change" : "";
  return `${codeSpan(oneLine(comment.file))} ${lines}${side}`;
}

export function readerNote(discard: DiscardRecord | undefined): string[] {
  return discard?.note === undefined ? [] : ["The reader's note:", fenced(discard.note)];
}

function showable(text: string): string {
  return withoutUnshowable(text.replaceAll("\t", "    "));
}

export function oneLine(text: string): string {
  return showable(text).replaceAll("\n", " ").trim();
}

export function fenced(text: string): string {
  const body = showable(text).replace(/\n+$/u, "");
  const fence = fenceFor(body);
  return `${fence}text\n${body}\n${fence}`;
}
