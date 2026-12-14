import {
  type Comment,
  type ImportedReview,
  type ReviewArtifactDraft,
  type ReviewComment,
  type ReviewLayer,
  type ReviewLayerDraft,
  type ReviewOverview,
} from "../../../shared/review";
import { assertNever } from "../../../shared/assert";
import {
  NO_RESOLUTIONS,
  resolutionOf,
  type CommentResolutions,
} from "../../../shared/comment-resolution";
import { countLabel } from "../../../shared/plural";
import { CommitSha, type DiffSelection, type RepoInfo, type ReviewRef } from "../../../shared/git";
import { filesByAnchorPath, type PatchFile } from "../../../shared/diff/patch";
import {
  codeSpan,
  exportedComment,
  promptBlocks,
  promptCommentOf,
  promptPreamble,
  type ExportedComment,
  type PromptComment,
} from "../../../shared/comment-prompt";
import { layerOwning } from "../../../shared/layers";

// The three review exports, all pure and headless so they snapshot and round-trip in
// tests without a window. `serializeReview` re-emits the authored `.reviewer.json` —
// the exact projection `importReview` reads, so an edited review re-serializes and
// re-imports identically; `reviewToMarkdown` renders a portable curated review in
// the authored layer order; `commentsToPrompt` renders all of a review's comments as a prompt
// for an agent to act on, from the per-comment blocks of `shared/comment-prompt.ts`, whose
// `commentToPrompt` is the one-comment prompt (shared, because `rvw brief` writes it too). None
// writes derived state: the
// app-assigned `id` is stripped, and outdated is a rendered note that never reaches the
// JSON. Disk I/O lives only in main (src/main/review/save.ts) — these produce strings.
//
// The prompt exports differ from the Markdown one in *who reads the output*. Markdown is
// read by a person who has the review; a prompt is read by an agent that does not — a
// fresh session, in the repo, with no memory of any of this. Everything the prompt says
// that the Markdown export does not (the imperative, the standing instructions of
// `promptPreamble`, the anchored code, the sentence explaining a deletions-side range) is
// there because that reader needs it, and everything both leave out is left out because
// neither does.

/** Re-emit the curated review to the artifact schema, authored fields only — the exact
 * inverse of what `importReview` derived. Comments drop their app-assigned `id` back to the
 * minimal wire shape; layers are re-nested and drop their stamped `id`/`parent`; the repo
 * goes back to the bare path its display name came from; refs and any embedded `patch` pass
 * through verbatim. A projection, not a gate: what is returned is the draft, unparsed —
 * parsing fills the array defaults back in, and an exported artifact should read like a
 * hand-authored one rather than one carrying `"children": []` under every leaf. The gate is the
 * caller's `safeParse` (`stores/review/export.ts`), which turns a shape that would not re-import
 * into a banner; a parse here threw out of an async store action, where nobody saw it. */
export function serializeReview(review: ImportedReview): ReviewArtifactDraft {
  // The optional four follow the same absent-key rule the artifact's own optionals take:
  // a comment that carries no tag re-emits without the key, never with an empty string. A
  // field added to `ReviewComment` and not copied here round-trips through import and is
  // silently dropped on export, which is why this projection names every field by hand
  // rather than spreading — the spread would carry the app-assigned `id` back out.
  const comments: ReviewComment[] = review.comments.map((comment) => ({
    file: comment.file,
    side: comment.side,
    startLine: comment.startLine,
    endLine: comment.endLine,
    body: comment.body,
    ...(comment.tag === undefined ? {} : { tag: comment.tag }),
    ...(comment.severity === undefined ? {} : { severity: comment.severity }),
    ...(comment.evidence === undefined ? {} : { evidence: comment.evidence }),
    // Including one the reader refined in the app: the exported file is the review they would
    // hand on, and the text they signed for the author is part of it.
    ...(comment.postable === undefined ? {} : { postable: comment.postable }),
  }));
  const artifact: ReviewArtifactDraft = {
    repo: review.repo.path,
    base: review.base,
    head: review.head,
    // Absent patch stays an absent key (the import contract's optional), not an
    // empty string — a null patch and an empty patch are not the same artifact.
    ...(review.patch === null ? {} : { patch: review.patch }),
    // Provenance the app never authors and never edits: whatever `rvw emit` stamped comes
    // back out unchanged, so re-emitting a review does not quietly re-date it to now.
    ...(review.reviewedHead === null ? {} : { reviewedHead: review.reviewedHead }),
    // The pull request, on the same rule: `rvw emit --pr` recorded it and the app never edits
    // it, so a review exported from the app still links its comments to the same PR.
    ...(review.pr === null ? {} : { pr: review.pr }),
    // The overview round-trips verbatim, on the same absent-key rule: a review with no
    // overview re-emits without the key, never with a null one.
    ...(review.overview === null ? {} : { overview: review.overview }),
    ...(comments.length === 0 ? {} : { comments }),
    ...(review.layers.length === 0 ? {} : { layers: nestLayers(review.layers) }),
  };
  return artifact;
}

/** The flat in-app layers folded back into the authored tree: each layer hangs off the one
 * its `parent` names, keeping its order among its siblings, and the stamped `id`/`parent`
 * are dropped — they are identity the app assigned, never something anyone wrote. An empty
 * `children` is omitted rather than emitted, for the same reason the import never asked for
 * it. A `parent` naming no layer in the array re-emits as a root, the same fail-soft the
 * outline reads it with, so an export can never silently lose a layer.
 *
 * @internal Exported for its own unit test only — `serializeReview` is the one caller. */
export function nestLayers(layers: readonly ReviewLayer[]): ReviewLayerDraft[] {
  const nodes = layers.map(
    (layer): ReviewLayerDraft => ({
      label: layer.label,
      ...(layer.summary === undefined ? {} : { summary: layer.summary }),
      ...(layer.description === undefined ? {} : { description: layer.description }),
      ...(layer.ranges.length === 0 ? {} : { ranges: layer.ranges }),
      // `skim` re-emits on the same absent-key rule as the prose fields: it is the author's
      // mark, the app never sets or clears it, and a layer that carried it in must carry it
      // back out or a round trip through the app silently un-marks the mechanical chapter.
      ...(layer.skim === undefined ? {} : { skim: layer.skim }),
    }),
  );
  const indexById = new Map(layers.map((layer, index) => [layer.id, index]));
  const roots: ReviewLayerDraft[] = [];
  layers.forEach((layer, index) => {
    const node = nodes[index];
    if (node === undefined) {
      return;
    }
    const parentIndex = layer.parent === undefined ? undefined : indexById.get(layer.parent);
    const parent =
      parentIndex === undefined || parentIndex === index ? undefined : nodes[parentIndex];
    if (parent === undefined) {
      roots.push(node);
    } else if (parent.children === undefined) {
      parent.children = [node];
    } else {
      parent.children.push(node);
    }
  });
  return roots;
}

/** git's empty-tree object hash: the base an unborn repo's first (staged) diff is
 * taken against. It is a valid `CommitSha` (40-hex), so a working-tree review
 * authored before the repo has any commit still records schema-valid refs —
 * the frozen patch beside it, never these refs, is what renders. */
const EMPTY_TREE_SHA = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

/** How a plain repo session's on-screen diff becomes an artifact's `repo`/`base`/`head`:
 * the refs to record, and whether a frozen patch must ride along because those refs alone
 * cannot reproduce the exact diff its comments were authored against. */
export type ExportSourcePlan = {
  repo: RepoInfo;
  base: ReviewRef;
  head: ReviewRef;
  needsPatch: boolean;
  /** The commit `head` names right now — the artifact's `reviewedHead`. Null only where
   * there is no commit to name at all (an unborn repo's working tree). */
  reviewedHead: CommitSha | null;
};

/** Express a plain repo session's diff (one with no imported `reviewOrigin`) as an
 * export source. A branch comparison round-trips as pure refs — a `reviewRefs`
 * re-derive reproduces its three-dot diff exactly — so it needs no patch. Every
 * other arm embeds a frozen patch: a commit range's diff is taken against
 * `first`'s parent (which the refs do not name), and a working-tree diff has no ref
 * for its new side. `headSha` is the session HEAD (the newest log commit), the
 * committed endpoint a working-tree diff records as provenance; `null` only on an
 * unborn repo, where the empty-tree hash stands in. */
export function exportSourceFor(
  selection: DiffSelection,
  repo: RepoInfo,
  headSha: CommitSha | null,
): ExportSourcePlan {
  const refs = ((): Omit<ExportSourcePlan, "reviewedHead"> => {
    switch (selection.kind) {
      case "branches":
      case "reviewRefs":
        return { repo, base: selection.base, head: selection.head, needsPatch: false };
      case "commitRange":
        return { repo, base: selection.first, head: selection.last, needsPatch: true };
      case "commitRangeWithUncommitted":
        return { repo, base: selection.first, head: headSha ?? selection.first, needsPatch: true };
      case "uncommitted": {
        const ref = headSha ?? EMPTY_TREE_SHA;
        return { repo, base: ref, head: ref, needsPatch: true };
      }
      default:
        return assertNever(selection);
    }
  })();
  return {
    ...refs,
    // One rule over every arm, and the same one `rvw emit` applies: the commit `head`
    // resolves to. Three of the four arms already pin a sha, so `head` *is* the answer
    // there; only a branch comparison records a name, and the session HEAD is what that
    // name points at right now. Stated once rather than per arm, because a fifth selection
    // kind should not have to remember this.
    reviewedHead: CommitSha.safeParse(refs.head).success ? refs.head : headSha,
  };
}

export type MarkdownReview = {
  repo: RepoInfo;
  base: ReviewRef;
  head: ReviewRef;
  /** The authored overview, or null: it becomes the document's title and lead, so the
   * export reads as the review the app opens on rather than a bare comment dump. */
  overview: ReviewOverview | null;
  layers: readonly ReviewLayer[];
  comments: readonly ExportedComment[];
};

/** Project the in-app comments to Markdown comments: each resolved against the loaded diff
 * exactly as the line annotations do (`exportedComment`), with the reader's mark. */
export function markdownCommentsFrom(
  comments: readonly Comment[],
  files: readonly PatchFile[],
  frozen: boolean,
  /** The reader's marks. Defaults to none, so a caller that has no progress in hand exports
   * the review exactly as it did before marks existed. */
  resolutions: CommentResolutions = NO_RESOLUTIONS,
): ExportedComment[] {
  const byPath = filesByAnchorPath(files);
  return comments.map((comment) =>
    exportedComment(
      comment,
      byPath.get(comment.file) ?? null,
      frozen,
      resolutionOf(resolutions, comment),
    ),
  );
}

/** Project the in-app comments for a prompt: the same projection the Markdown export takes,
 * through the same rename-aware lookup, plus the anchored code (`promptCommentOf`, which `rvw
 * brief` calls too). */
export function promptCommentsFrom(
  comments: readonly Comment[],
  files: readonly PatchFile[],
  frozen: boolean,
  resolutions: CommentResolutions = NO_RESOLUTIONS,
): PromptComment[] {
  const byPath = filesByAnchorPath(files);
  return comments.map((comment) =>
    promptCommentOf(
      comment,
      byPath.get(comment.file) ?? null,
      frozen,
      resolutionOf(resolutions, comment),
    ),
  );
}

/** A comment belongs to the layer that owns it — the deepest one whose own ranges cover
 * it (`layerOwning`), which is the same rule the overview counts by, so the export and the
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
 * regenerated export is byte-identical and snapshot-testable. */
function compareComments(a: ExportedComment, b: ExportedComment): number {
  if (a.file !== b.file) return a.file < b.file ? -1 : 1;
  if (a.startLine !== b.startLine) return a.startLine - b.startLine;
  if (a.endLine !== b.endLine) return a.endLine - b.endLine;
  if (a.side !== b.side) return a.side < b.side ? -1 : 1;
  return 0;
}

function locationOf(comment: ExportedComment): string {
  const range =
    comment.startLine === comment.endLine
      ? `L${comment.startLine}`
      : `L${comment.startLine}–${comment.endLine}`;
  const tags: string[] = [];
  // The additions side is the diff's default reading; only a deletion-side anchor
  // needs the side spelled out to place the reader. Outdated rides the same paren.
  if (comment.side === "deletions") tags.push("deletions");
  if (comment.outdated) tags.push("outdated");
  return tags.length === 0 ? range : `${range} (${tags.join(", ")})`;
}

/** Text on a heading line, from a field that was never constrained to one line. Line
 * breaks collapse to a single space — the words survive, the document's structure does
 * not move — and the two `#` runs an ATX line reads as markers are escaped: a leading one,
 * so a label cannot spell a level of its own, and a trailing one, which CommonMark takes
 * for the optional *closing* sequence and drops (`## Foo ##` is the heading "Foo", so an
 * unescaped label ending in hashes silently loses them). Escaping the first `#` of each
 * run is enough — the rest of the run is then no longer marker-adjacent. Everything else
 * is left alone: a heading is a phrase, and escaping punctuation an author typed on
 * purpose would make the export read worse than the app does. */
function headingText(text: string): string {
  const oneLine = text.replaceAll(/\s*[\r\n]+\s*/gu, " ").trim();
  return oneLine.replace(/^#/u, "\\#").replace(/(\s)(#+)$/u, "$1\\$2");
}

/** The author's own vocabulary as a header segment: the severity first — it is the axis,
 * and it is what a reader triaging a long export scans — then the tag. The tag goes
 * through `codeSpan` and the severity does not, which is the escaping rule of this file
 * applied literally: a tag is free text nothing validated as Markdown (an author may
 * legitimately write `a*b` or a backtick in one), while a severity is a word from a closed
 * enum in this codebase and reads better unquoted. Empty when the author set neither, so a
 * review that uses no vocabulary exports exactly the bullets it did before. */
function labelsOf(comment: ExportedComment): string {
  const labels: string[] = [];
  if (comment.severity !== undefined) {
    labels.push(comment.severity);
  }
  if (comment.tag !== undefined) {
    labels.push(codeSpan(comment.tag));
  }
  return labels.length === 0 ? "" : ` · ${labels.join(" · ")}`;
}

/** The reader's mark as a header segment, kept apart from `labelsOf` beside it because the
 * two are different claims: those are what the review said about a finding, this is what one
 * person did about it. "marked" is the word that says so — a bare `addressed` in the same
 * dot-separated run would read as another label the author wrote. Empty for an unanswered
 * comment, so a review nobody has marked exports exactly the bullets it did before. */
function markOf(comment: ExportedComment): string {
  return comment.resolution === undefined ? "" : ` · marked ${comment.resolution}`;
}

/** One comment as a list item: a machine-token header (`path` + location as code
 * spans, then the authored labels) then the body inline, its continuation lines indented
 * so a multi-line body stays inside the item.
 *
 * Evidence follows as a second paragraph of the same item, under its own label and at the
 * same two-space indent: it is markdown the author wrote, so it passes through verbatim —
 * including its own fences, which survive the indent — and the blank line before it is
 * what keeps it a paragraph of this item rather than the start of a new one. Blank lines
 * inside it stay blank rather than becoming two spaces, so the output has no trailing
 * whitespace to make a re-export differ from a hand-written file. */
function commentBullet(comment: ExportedComment): string {
  const [first, ...rest] = comment.body.split("\n");
  const head = `- ${codeSpan(comment.file)} ${locationOf(comment)}${labelsOf(comment)}${markOf(comment)} — ${first ?? ""}`;
  const lines = [head, ...rest.map((line) => `  ${line}`)];
  const evidence = comment.evidence;
  if (evidence !== undefined) {
    lines.push(
      "",
      "  Evidence:",
      "",
      ...evidence.split("\n").map((line) => (line.trim() === "" ? "" : `  ${line}`)),
    );
  }
  return lines.join("\n");
}

/** The curated review as portable Markdown: a repo + `base…head` header, then one
 * `##` section per layer in authored reading order — its summary, when it has one, and the
 * comments it covers — and a general section for any layer-less comments. A review
 * with an overview leads with it: its title becomes the `#` heading and its body the
 * lead paragraphs, which need no conversion — the markdown-lite grammar (paragraphs,
 * code spans, `[label](path)` links) is already Markdown. Machine tokens (paths, refs)
 * render as code spans; the output ends in exactly one newline, deterministic so it is
 * snapshot-testable.
 *
 * The body's component tags (`<Callout tone='risk'>…</Callout>`, `shared/document.ts`) go
 * out **as written**. Unwrapping each to plain markdown was the alternative and was not
 * taken: the only general way to do it is to re-stringify the parsed tree, which rewrites
 * every line of the author's prose into the serializer's spelling (list markers, emphasis,
 * escapes) to change a handful; and a per-tag source rewrite is a second rendering of each
 * tag to keep in step with the app's, for a file whose readers — a markdown viewer that
 * drops an unknown tag and keeps its text, or an agent that reads `rvw components` — lose
 * little by seeing the tag. The layer descriptions, the other tier that takes tags, are not
 * exported at all (only the one-line summary is). */
export function reviewToMarkdown(review: MarkdownReview): string {
  const other: ExportedComment[] = [];
  const byLayer: ExportedComment[][] = review.layers.map(() => []);
  for (const comment of review.comments) {
    const index = layerIndexOfComment(review.layers, comment);
    if (index === null) {
      other.push(comment);
    } else {
      byLayer[index]?.push(comment);
    }
  }

  const overview = review.overview;
  const lines: string[] =
    overview === null
      ? [`# Review — ${headingText(review.repo.name)}`, ""]
      : [`# ${headingText(overview.title)}`, "", `Review — ${codeSpan(review.repo.name)}`, ""];
  lines.push(`${codeSpan(review.base)} … ${codeSpan(review.head)}`);
  if (overview !== null) {
    // The verdict above the prose, on a line of its own, exactly where the app puts the chip.
    // A record of a review that drops the reviewer's conclusion is a record of half of it —
    // the same reason `labelsOf` carries severity and tag onto every bullet. The word is the
    // author's and goes out unquoted: it is a value from a closed enum in this codebase, not
    // free text a `#` could restructure the document from.
    if (overview.verdict !== undefined) {
      lines.push("", `Verdict — ${overview.verdict}`);
    }
    lines.push("", overview.body.trim());
  }

  review.layers.forEach((layer, index) => {
    // A layer's summary is optional, so a layer that carries only a label contributes a
    // heading and its comments — never a blank line standing in for prose nobody wrote.
    lines.push("", `## ${headingText(layer.label)}`);
    if (layer.summary !== undefined) {
      lines.push("", layer.summary);
    }
    const covered = (byLayer[index] ?? []).toSorted(compareComments);
    if (covered.length > 0) {
      lines.push("", ...covered.map((comment) => commentBullet(comment)));
    }
  });

  if (other.length > 0) {
    lines.push(
      "",
      "## Other comments",
      "",
      ...other.toSorted(compareComments).map((comment) => commentBullet(comment)),
    );
  }

  return `${lines.join("\n")}\n`;
}

// ── The prompt exports ──────────────────────────────────────────────────────────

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
  /** Whether to carry the comments the reader has already marked. False — the default — is
   * the work order: what is still open. True is the whole review, for the reader who wants
   * the agent to see what was already decided. */
  includeResolved?: boolean;
};

/** Every comment of a review as one prompt: a header naming the change and the diff, then
 * the comments grouped under the layer that owns each — the same `layerOwning` rule the
 * overview counts by and the Markdown export sections by, so no surface sections a comment
 * differently from another.
 *
 * Layer order, because it is the order the review was *authored* in, and passing it through
 * is the one thing this export does about priority. It never re-orders and never ranks.
 *
 * Two differences from the Markdown export, both because this is a work order rather than a
 * document of the review: a layer with no comments contributes no section (there is nothing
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
  const included = review.includeResolved
    ? review.comments
    : review.comments.filter((comment) => comment.resolution === undefined);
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
        : ` ${countLabel(excluded, "further comment")} the reader has already marked addressed, skipped or disagreed with ${excluded === 1 ? "is" : "are"} not included.`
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
