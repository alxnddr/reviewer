import { tallyResolutions, resolutionOf } from "../../../shared/comment-resolution";
import type { CommentResolutions } from "../../../shared/comment-resolution";
import type { PostedCommentState } from "../../../shared/github-posting";
import { firstLayerCovering } from "../../../shared/layers";
import { findingClaim, parseMarkdown, type PlainRun } from "../../../shared/markdown";
import { parseDocument } from "../../../shared/document";
import {
  CommentSeverity,
  type Comment,
  type ReviewLayer,
  type ReviewOverview,
} from "../../../shared/review";
import type { CommentResolution } from "../../../shared/review-progress";
import { commentLocation } from "./comment-location";
import type { CommentNavEntry } from "./diff/comment-navigation";
import { postedStateOf, type PostingState } from "./github-posting";

// The Summary page as values: the findings it lists, in the order and groups it lists them, the
// counts it draws over them, and the paragraph it leads with. Pure, so every decision the page
// makes about what goes where is a test rather than a screen (`components/SummaryScreen.tsx`
// draws it).
//
// **Two orders, on purpose.** Inside a group the rows keep diff order — the order the rail's
// list, the diff's `i/N` counter and `n`/`p` share (`orderedComments`) — so the page and the rail
// agree wherever they can. The groups themselves are by severity, which is the one thing this
// page is for: "how bad is it" answered before the reader reads a word. That puts a second order
// beside the rail's, which `CommentsPanel` refused twice for a reason this page answers rather
// than ignores: no counter is drawn over this order, so "the third row" and "3 of 7" can never
// name two different findings. The rail and the diff keep theirs untouched.
//
// **Nothing sorts or hides a marked finding.** A mark dims a row in place (the page's look); a
// row never moves because the reader answered it, for `CommentThread`'s reason — a review read a
// second time shows the same findings in the same places.
//
// **Without severities there are no groups.** A review whose findings carry none (every review
// written before the field, and a reader's own comments, which never carry one) is one flat list
// in diff order with no heading, which is what it was in the rail. "Not ranked" is a group only
// beside ranked ones, where it says something.

/** A finding's group: one of the author's severities, or none. */
export type SeverityGroup = CommentSeverity | "unranked";

/** The groups in the order the page draws them: the severities in the enum's own order, then the
 * unranked. Derived from the enum so a fourth severity is not a second list to edit. */
export const SEVERITY_GROUPS: readonly SeverityGroup[] = [...CommentSeverity.options, "unranked"];

/** One finding as the page lists it. */
export type SummaryRow = {
  comment: Comment;
  /** The claim the body opens with — the `<Finding>` card's and `rvw show`'s (`findingClaim`). */
  claim: readonly PlainRun[];
  /** Where it is, short: the file's base name and the lines. */
  place: string;
  /** The same place with the whole path, for the hover hint the short one leaves out. */
  location: string;
  /** The chapter Open in diff opens it in, or null for the full diff (a finding no layer
   * claims). */
  layerId: string | null;
  mark: CommentResolution | null;
  posted: PostedCommentState | null;
  /** Its anchor no longer places on the loaded diff — the card's Outdated line. */
  outdated: boolean;
};

export type SummaryGroup = { severity: SeverityGroup; rows: readonly SummaryRow[] };

export type SeverityCount = { severity: SeverityGroup; count: number };

export type SummaryModel = {
  /** Whether any finding carries a severity. False: one flat group, drawn with no heading. */
  ranked: boolean;
  /** The non-empty groups, in `SEVERITY_GROUPS` order. */
  groups: readonly SummaryGroup[];
  /** How many findings each non-empty group holds, in the same order. */
  counts: readonly SeverityCount[];
  total: number;
  /** How many the reader has not marked — the rail's own tally (`tallyResolutions`), so the
   * page's "N of M open" and the Comments bar's can never disagree. */
  open: number;
  /** Every row's comment id, top to bottom, as the page draws them. */
  order: readonly Comment["id"][];
  /** The paragraph under the verdict, as document-tier markdown, or null for none. */
  lead: string | null;
};

export type SummaryInput = {
  overview: ReviewOverview;
  /** The review's comments in diff order (`orderedComments` over the full loaded diff). */
  entries: readonly CommentNavEntry[];
  layers: readonly ReviewLayer[];
  resolutions: CommentResolutions;
  posting: PostingState;
};

export function summaryModel(input: SummaryInput): SummaryModel {
  const { entries, layers, resolutions, posting } = input;
  const rows = entries.map((entry) => summaryRow(entry, layers, resolutions, posting));
  const ranked = rows.some((row) => row.comment.severity !== undefined);
  const groups = ranked ? severityGroups(rows) : flatGroup(rows);
  const comments = entries.map((entry) => entry.comment);
  return {
    ranked,
    groups,
    counts: groups.map((group) => ({ severity: group.severity, count: group.rows.length })),
    total: comments.length,
    open: tallyResolutions(comments, resolutions).open,
    order: groups.flatMap((group) => group.rows.map((row) => row.comment.id)),
    lead: summaryLead(input.overview),
  };
}

/** The unranked page's one group, holding every row in diff order, or none for no findings. */
function flatGroup(rows: readonly SummaryRow[]): SummaryGroup[] {
  return rows.length === 0 ? [] : [{ severity: "unranked", rows }];
}

/** The ranked page's groups: one per severity that has a finding, in `SEVERITY_GROUPS` order. */
function severityGroups(rows: readonly SummaryRow[]): SummaryGroup[] {
  return SEVERITY_GROUPS.map((severity) => ({
    severity,
    rows: rows.filter((row) => (row.comment.severity ?? "unranked") === severity),
  })).filter((group) => group.rows.length > 0);
}

function summaryRow(
  entry: CommentNavEntry,
  layers: readonly ReviewLayer[],
  resolutions: CommentResolutions,
  posting: PostingState,
): SummaryRow {
  const { comment } = entry;
  const location = commentLocation(comment);
  return {
    comment,
    claim: findingClaim(comment.body),
    place: location.slice(location.lastIndexOf("/") + 1),
    location,
    layerId: firstLayerCovering(layers, comment)?.id ?? null,
    mark: resolutionOf(resolutions, comment),
    posted: postedStateOf(posting, comment.id),
    outdated: entry.status === "outdated",
  };
}

/** The paragraph the page leads with: the overview body's first block, when that block is a
 * paragraph — the author's own opening words, which the authoring skill has asked to say what
 * the change does. Its source text, cut from the body by the parser's offsets, so it is drawn
 * through the same document tier as the Guide draws it. Null for a body that opens with a
 * heading, a list, a figure or nothing: a paragraph made up from those would be the app writing
 * in the author's name.
 *
 * Read with the document parser the Guide's renderer uses, and with plain CommonMark when the
 * body does not parse as a document — the renderer's own fallback, so a body the Guide draws as
 * plain prose leads the same way here. */
export function summaryLead(overview: ReviewOverview): string | null {
  const parsed = parseDocument(overview.body);
  const tree = parsed.ok ? parsed.tree : parseMarkdown(overview.body);
  const first = tree.children[0];
  if (first?.type !== "paragraph") {
    return null;
  }
  const start = first.position?.start.offset;
  const end = first.position?.end.offset;
  if (start === undefined || end === undefined) {
    return null;
  }
  return overview.body.slice(start, end);
}

/** A group's heading on the page. A closed switch, so a fourth severity is a compile error here
 * rather than a heading with no words. */
export function groupTitle(group: SeverityGroup): string {
  switch (group) {
    case "blocking":
      return "Blocking";
    case "important":
      return "Important";
    case "minor":
      return "Minor";
    case "unranked":
      return "Not ranked";
  }
}

/** A group's count as the page says it beside its dot: "3 important", "1 not ranked". The
 * severity is the author's lower-case word, as the pills print it. */
export function countPhrase({ severity, count }: SeverityCount): string {
  return `${count} ${groupTitle(severity).toLowerCase()}`;
}
