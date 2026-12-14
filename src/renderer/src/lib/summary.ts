import { tallyResolutions, resolutionOf } from "../../../shared/comment-resolution";
import type { CommentResolutions } from "../../../shared/comment-resolution";
import type { PostedCommentState } from "../../../shared/github-posting";
import { firstLayerCovering } from "../../../shared/layers";
import {
  findingClaim,
  flattenMarkdown,
  parseMarkdown,
  type PlainRun,
} from "../../../shared/markdown";
import { parseDocument } from "../../../shared/document";
import {
  CommentSeverity,
  type Comment,
  type ReviewLayer,
  type ReviewOverview,
  type ReviewVerdict,
} from "../../../shared/review";
import type { CommentResolution } from "../../../shared/review-progress";
import { commentLocation } from "./comment-location";
import type { CommentNavEntry } from "./diff/comment-navigation";
import { postedStateOf, type PostingState } from "./github-posting";

// The Summary page as values: the findings it lists, in the order and groups it lists them, the
// counts it draws over them, the verdict with its reason, and the paragraph it leads with. Pure, so every decision the page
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
  /** The words the header says: the claim the body opens with — the `<Finding>` card's and `rvw
   * show`'s (`findingClaim`) — or, when that holds none, the body's first words, else the place
   * (`rowWords`). */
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
  /** The author's verdict and its reason, or null for a review with no verdict. */
  verdict: SummaryVerdict | null;
  /** What the page leads with under the verdict, or null for nothing. */
  lead: SummaryLead | null;
};

/** The verdict block's contents. `because` lives inside it, so a reason cannot be drawn without
 * the verdict it explains. */
export type SummaryVerdict = { verdict: ReviewVerdict; because: string | null };

/** The paragraph the page leads with, and how it is drawn. `about` is the author's one line on
 * what the change does, comment-tier inline markdown (`ReviewOverview`); `opening` is the body's
 * first paragraph, for a review written before `about`, drawn by the Guide's document tier with a
 * way on into the Guide, because it *is* the Guide's opening and the rest follows there. */
export type SummaryLead = { kind: "about"; text: string } | { kind: "opening"; text: string };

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
  const groups = pageGroups(rows);
  const comments = entries.map((entry) => entry.comment);
  return {
    ranked,
    groups,
    counts: groups.map((group) => ({ severity: group.severity, count: group.rows.length })),
    total: comments.length,
    open: tallyResolutions(comments, resolutions).open,
    order: groups.flatMap((group) => group.rows.map((row) => row.comment.id)),
    verdict: summaryVerdict(input.overview),
    lead: summaryLead(input.overview),
  };
}

/** The page's order alone — what `N` and `P` walk on the Summary — from the comments in diff
 * order. The store asks for it at the press, where building every row would be work thrown
 * away; it goes through the one grouping the page draws with (`pageGroups`), so the walk and the
 * rows on screen cannot come to disagree about which finding is next. */
export function summaryOrder(entries: readonly CommentNavEntry[]): Comment["id"][] {
  return pageGroups(entries).flatMap((group) => group.rows.map((entry) => entry.comment.id));
}

/** The groups the page draws, for anything carrying its comment: ranked, one per severity that
 * has a finding, in `SEVERITY_GROUPS` order; unranked, one flat group in diff order; none for no
 * findings. */
function pageGroups<Row extends { comment: Comment }>(
  rows: readonly Row[],
): { severity: SeverityGroup; rows: readonly Row[] }[] {
  if (!rows.some((row) => row.comment.severity !== undefined)) {
    return rows.length === 0 ? [] : [{ severity: "unranked", rows }];
  }
  return SEVERITY_GROUPS.map((severity) => ({
    severity,
    rows: rows.filter((row) => (row.comment.severity ?? "unranked") === severity),
  })).filter((group) => group.rows.length > 0);
}

/** Where the focus goes on the Summary for one press of `N` (1) or `P` (-1): from no focus, the
 * first row or the last; from a row, the next one along. It stops at both ends rather than
 * wrapping as the diff's walk does — the diff's counter ("7 of 7" becoming "1 of 7") is what
 * makes its wrap legible, and this page draws no counter (the two orders argument above), so a
 * wrap here would be a jump from the bottom of the page to its top with nothing to say why. A
 * focus on a comment the page does not list (one focused in the diff and since discarded, say)
 * is treated as none. Null when there is nothing to walk. */
export function stepInOrder(
  order: readonly Comment["id"][],
  current: Comment["id"] | null,
  direction: 1 | -1,
): Comment["id"] | null {
  const at = current === null ? -1 : order.indexOf(current);
  if (at === -1) {
    return (direction === 1 ? order[0] : order.at(-1)) ?? null;
  }
  return order[Math.min(Math.max(at + direction, 0), order.length - 1)] ?? null;
}

/** The row to bring into view after a render, given the focus the page last saw and the focus
 * now: the new focus when it moved while the page was up, else none. The page starts out having
 * seen the focus it mounted with, so a mount follows nothing — whatever brought the page up (Back,
 * a tab switched back to, `O`) owes it a position (`lib/scroll.ts`'s `DocReturn`), and the row
 * pulling the page to itself on the mount is how Back once came back to the wrong pixel. */
export function rowToFollow(
  seen: Comment["id"] | null,
  focus: Comment["id"] | null,
): Comment["id"] | null {
  return focus === seen ? null : focus;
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
    claim: rowWords(comment.body, location),
    place: location.slice(location.lastIndexOf("/") + 1),
    location,
    layerId: firstLayerCovering(layers, comment)?.id ?? null,
    mark: resolutionOf(resolutions, comment),
    posted: postedStateOf(posting, comment.id),
    outdated: entry.status === "outdated",
  };
}

/** The words a row's header says: the claim the body opens with (`findingClaim`, the rail's, the
 * `<Finding>` card's and `rvw show`'s), else the first line of words the body holds, else where
 * the finding is. Never nothing: a row is a button, and one with an empty header is a blank bar
 * whose only words are a place that a narrow column hides.
 *
 * The claim comes up empty when the body's first block has no words — a link definition, an
 * image with no alt text, an empty emphasis, a rule, an empty fence. `findingClaim` is left as it
 * is, because three other surfaces read it and a card in the prose that named words from further
 * down would be quoting out of order where nothing says so; on this page the open row draws the
 * whole body under the header, so the words are seen where they stand too. The fallback is read
 * by the same flattening, so it is the same words the rail would show for that line. */
function rowWords(body: string, location: string): readonly PlainRun[] {
  const words = bodyWords(body);
  return words.length > 0 ? words : [{ code: true, text: location }];
}

/** The words of `rowWords` that come from the body: the claim, else its first words, else none.
 * `bodyAfterClaim` cuts by these, so the header and the cut under it agree about what was said. */
function bodyWords(body: string): readonly PlainRun[] {
  const claim = findingClaim(body);
  return runsText(claim).trim() === "" ? firstLineOfWords(flattenMarkdown(body)) : claim;
}

/** The first line of a flattened body that holds a word: leading blank text skipped, then cut at
 * the next line break, as `findingClaim` cuts. */
function firstLineOfWords(runs: readonly PlainRun[]): PlainRun[] {
  const line: PlainRun[] = [];
  for (const run of runs) {
    const text = line.length === 0 ? run.text.trimStart() : run.text;
    const cut = text.indexOf("\n");
    const kept = cut === -1 ? text : text.slice(0, cut).trimEnd();
    if (kept !== "") {
      line.push({ code: run.code, text: kept });
    }
    if (cut !== -1 && line.length > 0) {
      break;
    }
  }
  return line;
}

/** The verdict block, or null with no verdict. A `because` on an overview with no verdict is a
 * gate problem (`becauseWithoutVerdict`), but the reader still opens such a file, and the page
 * has nowhere to put a reason for no verdict, so it draws neither: no block, and no stray line
 * where the block would be. */
export function summaryVerdict(overview: ReviewOverview): SummaryVerdict | null {
  return overview.verdict === undefined
    ? null
    : { verdict: overview.verdict, because: overview.because ?? null };
}

/** The paragraph the page leads with: `about` when the review has it, else the body's opening
 * paragraph, else nothing.
 *
 * The opening is the fallback for reviews written before `about`, whose authoring skill asked the
 * body to open by saying what the change does: the body's first block, when that block is a
 * paragraph, as its source text cut by the parser's offsets, so it is drawn through the same
 * document tier the Guide draws it with. Null for a body that opens with a heading, a list, a
 * figure or nothing: a paragraph made up from those would be the app writing in the author's
 * name. It is read with the document parser the Guide's renderer uses, and with plain CommonMark
 * when the body does not parse as a document — the renderer's own fallback, so a body the Guide
 * draws as plain prose leads the same way here. */
export function summaryLead(overview: ReviewOverview): SummaryLead | null {
  if (overview.about !== undefined) {
    return { kind: "about", text: overview.about };
  }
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
  return { kind: "opening", text: overview.body.slice(start, end) };
}

/** A finding's body as its open row draws it, under the claim the row's header already shows in
 * full: the body without its first block when the claim is that whole block, the body as written
 * when the claim is only the block's first line, and null when nothing would be left.
 *
 * Without it an open row said its first sentence twice — once as the header's claim, once as
 * the body's opening paragraph straight under it — which is most findings, since the authoring
 * skill asks every body to open with a claim on a line of its own. Dropping the block only when
 * it *is* the claim keeps every word the author wrote on screen: a paragraph whose first line is
 * the claim and whose second goes on stays whole, because the header has only the first line.
 *
 * "The whole block" is decided by the header's own reading (`bodyWords`: `findingClaim`, or the
 * body's first words when the claim has none, both by `flattenMarkdown`) of that block, so the
 * header and this cut cannot disagree about where the claim ends. The cut
 * is by the parser's offsets, as `summaryLead`'s is, and takes out only the block's own source:
 * what stands before it (a link definition) and after it (the rest, and definitions the rest's
 * reference-style links still need) is kept as written. Read with plain CommonMark + GFM, the
 * comment tier `CommentBody` draws a body with. */
export function bodyAfterClaim(body: string): string | null {
  const blocks = parseMarkdown(body).children;
  const first = blocks.find((block) => block.type !== "definition");
  const start = first?.position?.start.offset;
  const end = first?.position?.end.offset;
  if (start === undefined || end === undefined) {
    return body;
  }
  // The block read with the body's link definitions beside it, as it is read in the body: alone,
  // a `[label][ref]` defined further down is its brackets, and would never match the claim.
  const definitions = blocks
    .filter((block) => block.type === "definition")
    .map((block) => body.slice(block.position?.start.offset, block.position?.end.offset));
  const opening = [body.slice(start, end), ...definitions].join("\n\n");
  const claim = runsText(bodyWords(body));
  if (claim === "" || runsText(flattenMarkdown(opening)) !== claim) {
    return body;
  }
  // Joined by one blank line, and only blank lines trimmed off the part after the cut, so an
  // indented code block standing next keeps the indent that makes it one.
  const rest = [
    body.slice(0, start).trim(),
    body.slice(end).replace(LEADING_BLANK_LINES, "").trimEnd(),
  ]
    .filter((part) => part !== "")
    .join("\n\n");
  return parseMarkdown(rest).children.every((block) => block.type === "definition") ? null : rest;
}

const LEADING_BLANK_LINES = /^(?:[ \t]*\r?\n)+/u;

function runsText(runs: readonly PlainRun[]): string {
  return runs.map((run) => run.text).join("");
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
