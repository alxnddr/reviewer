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

/** Project the in-app comments for a prompt through the rename-aware lookup, with the anchored
 * code (`promptCommentOf`, which `rvw brief` calls too). */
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

/** A comment belongs to the layer that owns it — the deepest one whose own ranges cover
 * it (`layerOwning`), which is the same rule the overview counts by, so the prompt and the
 * app never section a finding differently. Comments no layer covers fall to the general
 * section. */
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

/** Stable order within a section: by file, then line range, then side — so a
 * regenerated prompt is byte-identical and snapshot-testable. */
function compareComments(a: ExportedComment, b: ExportedComment): number {
  if (a.file !== b.file) return a.file < b.file ? -1 : 1;
  if (a.startLine !== b.startLine) return a.startLine - b.startLine;
  if (a.endLine !== b.endLine) return a.endLine - b.endLine;
  if (a.side !== b.side) return a.side < b.side ? -1 : 1;
  return 0;
}

/** Text on a heading line, from a field that was never constrained to one line. Line
 * breaks collapse to a single space — the words survive, the document's structure does
 * not move — and the two `#` runs an ATX line reads as markers are escaped: a leading one,
 * so a label cannot spell a level of its own, and a trailing one, which CommonMark takes
 * for the optional *closing* sequence and drops (`## Foo ##` is the heading "Foo", so an
 * unescaped label ending in hashes silently loses them). Escaping the first `#` of each
 * run is enough — the rest of the run is then no longer marker-adjacent. Everything else
 * is left alone: a heading is a phrase, and escaping punctuation an author typed on
 * purpose would make the prompt read worse than the app does. */
function headingText(text: string): string {
  const oneLine = text.replaceAll(/\s*[\r\n]+\s*/gu, " ").trim();
  return oneLine.replace(/^#/u, "\\#").replace(/(\s)(#+)$/u, "$1\\$2");
}

export type PromptReview = {
  repo: RepoInfo;
  /** The refs the review was authored against, or null for a session with no authored
   * origin — a plain repo diff the reader commented on themselves has none to name, and
   * the payload simply omits them rather than inventing a range. */
  refs: { base: ReviewRef; head: ReviewRef } | null;
  /** The overview, for its title alone: a fresh agent needs the name of the body of work,
   * and the body is 100–250 words about why the change exists rather than about the fixes. */
  overview: ReviewOverview | null;
  layers: readonly ReviewLayer[];
  comments: readonly PromptComment[];
  /** Whether to carry the comments the reader discarded. False — the default — is
   * the work order: what is still open. True is the whole review, for the reader who wants
   * the agent to see what was already decided. */
  includeDiscarded?: boolean;
};

/** Every comment of a review as one prompt: a header naming the change and the diff, then
 * the comments grouped under the layer that owns each — the same `layerOwning` rule the
 * overview counts by, so no surface sections a comment
 * differently from another.
 *
 * Layer order, because it is the order the review was *authored* in, and passing it through
 * is the one thing this prompt does about priority. It never re-orders and never ranks.
 *
 * Because this is a work order rather than a document of the review, a layer with no comments contributes no section (there is nothing
 * to do under it), and nothing is numbered — the payload runs in layer order while the
 * sidebar list runs in diff order, so any number here would name a different comment than
 * the same number there. Each block is identified by its anchor, which is how every surface
 * in the app already identifies a comment and the only identifier an agent can act on. */
export function commentsToPrompt(review: PromptReview): string {
  // The work order is what is still open. A reader who has just had an agent fix three of
  // seven comments and copies again should not be handing the same agent the three it
  // already did — that is the whole reason the marks exist. What the payload must never do
  // is contain *less* than the review without saying so, which is what the header sentence
  // below is for: a silent subset is a payload the reader cannot check.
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
    // Only worth a heading when there are layer sections for it to sit apart from: on a
    // review with no layers at all these are simply the comments, and a lone "Other
    // comments" over all of them would be naming a distinction that does not exist.
    if (sections.length > 0) {
      lines.push("", "## Other comments");
    }
    lines.push("", ...promptBlocks(loose));
  }
  return `${lines.join("\n")}\n`;
}
