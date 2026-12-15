import type { Comment, ReviewLayer, ReviewOverview } from "../../../shared/review";
import { NO_DISCARDS, discardOf, type CommentDiscards } from "../../../shared/comment-discard";
import { countLabel } from "../../../shared/plural";
import type { RepoInfo, ReviewRef } from "../../../shared/git";
import { filesByAnchorPath, type PatchFile } from "../../../shared/diff/patch";
import {
  codeSpan,
  promptBlocks,
  promptCommentOf,
  promptPreamble,
  type ExportedComment,
  type PromptComment,
} from "../../../shared/comment-prompt";
import { layerOwning } from "../../../shared/layers";

export function promptCommentsFrom(
  comments: readonly Comment[],
  files: readonly PatchFile[],
  frozen: boolean,
  discards: CommentDiscards = NO_DISCARDS,
): PromptComment[] {
  const byPath = filesByAnchorPath(files);
  return comments.map((comment) =>
    promptCommentOf(
      comment,
      byPath.get(comment.file) ?? null,
      frozen,
      discardOf(discards, comment),
    ),
  );
}

function layerIndexOfComment(
  layers: readonly ReviewLayer[],
  comment: ExportedComment,
): number | null {
  const owner = layerOwning(layers, comment);
  if (owner === null) {
    return null;
  }
  const index = layers.findIndex((layer) => layer.id === owner.id);
  return index === -1 ? null : index;
}

function compareComments(a: ExportedComment, b: ExportedComment): number {
  if (a.file !== b.file) return a.file < b.file ? -1 : 1;
  if (a.startLine !== b.startLine) return a.startLine - b.startLine;
  if (a.endLine !== b.endLine) return a.endLine - b.endLine;
  if (a.side !== b.side) return a.side < b.side ? -1 : 1;
  return 0;
}

// CommonMark reads a trailing # run as a closing sequence, so leading and trailing runs are escaped.
function headingText(text: string): string {
  const oneLine = text.replaceAll(/\s*[\r\n]+\s*/gu, " ").trim();
  return oneLine.replace(/^#/u, "\\#").replace(/(\s)(#+)$/u, "$1\\$2");
}

export type PromptReview = {
  repo: RepoInfo;
  refs: { base: ReviewRef; head: ReviewRef } | null;
  overview: ReviewOverview | null;
  layers: readonly ReviewLayer[];
  comments: readonly PromptComment[];
  includeDiscarded?: boolean;
};

export function commentsToPrompt(review: PromptReview): string {
  const included = review.includeDiscarded
    ? review.comments
    : review.comments.filter((comment) => comment.discard === undefined);
  const excluded = review.comments.length - included.length;
  const other: PromptComment[] = [];
  const byLayer: PromptComment[][] = review.layers.map(() => []);
  for (const comment of included) {
    const index = layerIndexOfComment(review.layers, comment);
    if (index === null) {
      other.push(comment);
    } else {
      byLayer[index]?.push(comment);
    }
  }
  const sections = review.layers.flatMap((layer, index) => {
    const covered = byLayer[index] ?? [];
    return covered.length === 0 ? [] : [{ label: layer.label, comments: covered }];
  });
  const loose = other.toSorted(compareComments);

  const title = review.overview?.title;
  const count = included.length;
  const refs =
    review.refs === null ? "" : ` (${codeSpan(review.refs.base)} … ${codeSpan(review.refs.head)})`;
  const lines: string[] = [
    title === undefined
      ? "# Code review comments"
      : `# Code review comments — ${headingText(title)}`,
    "",
    `${countLabel(count, "comment")} from a code review of ${codeSpan(review.repo.name)}${refs}. Address each one.${
      sections.length === 0 ? "" : " They are grouped in the review’s own reading order."
    }${
      excluded === 0
        ? ""
        : ` ${countLabel(excluded, "further comment")} the reader discarded ${excluded === 1 ? "is" : "are"} not included.`
    }`,
    "",
    ...promptPreamble(true),
  ];
  for (const section of sections) {
    lines.push(
      "",
      `## ${headingText(section.label)}`,
      "",
      ...promptBlocks(section.comments.toSorted(compareComments)),
    );
  }
  if (loose.length > 0) {
    if (sections.length > 0) {
      lines.push("", "## Other comments");
    }
    lines.push("", ...promptBlocks(loose));
  }
  return `${lines.join("\n")}\n`;
}
