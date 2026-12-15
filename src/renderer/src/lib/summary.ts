import type { Root, RootContent } from "mdast";
import {
  discardOf,
  isDiscarded,
  tallyDiscards,
  type CommentDiscard,
  type CommentDiscards,
} from "../../../shared/comment-discard";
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
// **A discarded finding sinks to Discarded.** The page is where findings are triaged, so a finding
// the reader discarded leaves the groups for one Discarded list under them, in the same
// severity-then-diff order. Where a row stands is a function of the discards alone, so a review read a second time
// shows the same findings in the same places. The rail and the diff keep diff order.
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
   * show`'s (`findingClaim`) — or, when that holds none, the first line of the first block that
   * has words, else the place (`rowWords`). */
  claim: readonly PlainRun[];
  /** Where it is, short: the file's base name and the lines. */
  place: string;
  /** The same place with the whole path, for the hover hint the short one leaves out. */
  location: string;
  /** The chapter Open in diff opens it in, or null for the full diff (a finding no layer
   * claims). */
  layerId: string | null;
  discard: CommentDiscard | null;
  posted: PostedCommentState | null;
  /** Its anchor no longer places on the loaded diff — the card's Outdated line. */
  outdated: boolean;
};

export type SummaryGroup = { severity: SeverityGroup; rows: readonly SummaryRow[] };

export type SeverityCount = { severity: SeverityGroup; count: number };

export type SummaryModel = {
  /** Whether any finding carries a severity. False: one flat group, drawn with no heading. */
  ranked: boolean;
  /** The non-empty groups of kept findings, in `SEVERITY_GROUPS` order. */
  groups: readonly SummaryGroup[];
  /** The discarded findings, under the groups: by severity, then diff order. */
  discarded: readonly SummaryRow[];
  /** How many findings each non-empty group holds, in the same order. */
  counts: readonly SeverityCount[];
  total: number;
  /** How many the reader kept — the rail's own tally (`tallyDiscards`), so the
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
  discards: CommentDiscards;
  posting: PostingState;
};

export function summaryModel(input: SummaryInput): SummaryModel {
  const { entries, layers, discards, posting } = input;
  const rows = entries.map((entry) => summaryRow(entry, layers, discards, posting));
  const ranked = rows.some((row) => row.comment.severity !== undefined);
  const { groups, discarded } = pageGroups(rows, (row) => row.discard !== null);
  const comments = entries.map((entry) => entry.comment);
  return {
    ranked,
    groups,
    discarded,
    counts: severityGroups(rows).map((group) => ({
      severity: group.severity,
      count: group.rows.length,
    })),
    total: comments.length,
    open: tallyDiscards(comments, discards).open,
    order: pageOrder({ groups, discarded }),
    verdict: summaryVerdict(input.overview),
    lead: summaryLead(input.overview),
  };
}

/** The page's order alone — what `N` and `P` walk on the Summary — from the comments in diff
 * order. The store asks for it at the press, where building every row would be work thrown
 * away; it goes through the one grouping the page draws with (`pageGroups`), so the walk and the
 * rows on screen cannot come to disagree about which finding is next. */
export function summaryOrder(
  entries: readonly CommentNavEntry[],
  discards: CommentDiscards,
): Comment["id"][] {
  return pageOrder(pageGroups(entries, (entry) => isDiscarded(discards, entry.comment)));
}

function pageOrder<Row extends { comment: Comment }>(page: {
  groups: readonly { rows: readonly Row[] }[];
  discarded: readonly Row[];
}): Comment["id"][] {
  return [...page.groups.flatMap((group) => group.rows), ...page.discarded].map(
    (row) => row.comment.id,
  );
}

/** The page's two parts: the kept rows in their severity groups, and the discarded ones in one
 * list under them, in the same order the groups would have put them. */
function pageGroups<Row extends { comment: Comment }>(
  rows: readonly Row[],
  isDiscardedRow: (row: Row) => boolean,
): { groups: { severity: SeverityGroup; rows: readonly Row[] }[]; discarded: Row[] } {
  const ranked = severityGroups(rows);
  return {
    groups: ranked
      .map((group) => ({
        severity: group.severity,
        rows: group.rows.filter((row) => !isDiscardedRow(row)),
      }))
      .filter((group) => group.rows.length > 0),
    discarded: ranked.flatMap((group) => group.rows.filter(isDiscardedRow)),
  };
}

/** Rows by severity: ranked, one group per severity that has a finding, in `SEVERITY_GROUPS`
 * order; unranked, one flat group in diff order; none for no findings. */
function severityGroups<Row extends { comment: Comment }>(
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

/** Where the focus goes once the focused finding is discarded: the next kept finding below it in
 * the page's order before the discard, else the nearest one above, else none left to triage. */
export function nextOpenFinding(
  order: readonly Comment["id"][],
  isOpen: (id: Comment["id"]) => boolean,
  marked: Comment["id"],
): Comment["id"] | null {
  const at = order.indexOf(marked);
  const below = order.slice(at + 1).find((id) => isOpen(id));
  return below ?? order.slice(0, Math.max(at, 0)).findLast((id) => isOpen(id)) ?? null;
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
  discards: CommentDiscards,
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
    discard: discardOf(discards, comment),
    posted: postedStateOf(posting, comment.id),
    outdated: entry.status === "outdated",
  };
}

/** The words a row's header says: the body's own words as `headerReading` reads them, else where
 * the finding is. Never nothing: a row is a button, and one with an empty header is a blank bar
 * whose only words are a place that a narrow column hides. */
function rowWords(body: string, location: string): readonly PlainRun[] {
  const { words } = headerReading(body);
  return words.length > 0 ? words : [{ code: true, text: location }];
}

/** A stretch of a body's source, by the parser's offsets. */
type SourceSpan = { start: number; end: number };

/** One block of a body, with the source that reads on its own as the block reads in the body. */
type StandaloneBlock = { node: RootContent; span: SourceSpan; source: string };

/** A body's blocks as a reader meets them — every top-level block but its link definitions, which
 * draw nothing — each with the source to draw or flatten it alone: its own text cut by the
 * parser's offsets, then the body's definitions after a blank line, because alone a
 * `[label][ref]` defined elsewhere in the body is its brackets. With no definitions the source is
 * exactly the block's text.
 *
 * The one cut a row's header (`headerReading`) and the page's lead (`summaryLead`) both take. The
 * lead once cut its paragraph without the definitions while the header carried them, and a
 * reference-style link drew as a link in the Guide and as brackets on the Summary. */
function standaloneBlocks(body: string, tree: Root): StandaloneBlock[] {
  const spanned = tree.children.flatMap((node) => {
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    return start === undefined || end === undefined ? [] : [{ node, span: { start, end } }];
  });
  const definitions = spanned
    .filter(({ node }) => node.type === "definition")
    .map(({ span }) => body.slice(span.start, span.end));
  return spanned
    .filter(({ node }) => node.type !== "definition")
    .map(({ node, span }) => ({
      node,
      span,
      source: [body.slice(span.start, span.end), ...definitions].join("\n\n"),
    }));
}

/** How a row reads a finding's body, once, for both its halves: the words the header says, and
 * the block the open row leaves out under it — the block those words come from, when they are all
 * of that block's words, else null (they are only its first line, or the body holds no words).
 * `rowWords` and `bodyAfterClaim` both take this one reading, so the header and the cut under it
 * cannot disagree about which block was said.
 *
 * The words come from one block: the first that holds any. They are the claim the body opens with
 * when it has one (`findingClaim`, the rail's, the `<Finding>` card's and `rvw show`'s), which is
 * always that block's first line. When the claim is empty — the first block holds no words (a link
 * definition, a rule (`---`, or spaced asterisks such as `** **`), an empty fence, an image with
 * no alt text, an empty link), or
 * none on its first line — the header says that block's first line of words instead.
 * `findingClaim` is left as it is, because three other surfaces read it and a card in the prose
 * that named words from further down would be quoting out of order where nothing says so; here
 * the wordless block stays in the open row, where it stands, above the rest.
 *
 * A block is read as `standaloneBlocks` cuts it, with the body's link definitions beside it, as it
 * is read in the body. Read with plain CommonMark + GFM, the comment tier `CommentBody` draws a
 * body with, and flattened by the rail's own reading (`flattenMarkdown`), so the header says what
 * the rail would show for that line. */
type HeaderReading = { words: readonly PlainRun[]; wholeBlock: SourceSpan | null };

// A pure function of the body that parses it up to three times; the page rebuilds every row on
// each visit and each load, so the reading is kept per body text.
const HEADER_READINGS = new Map<string, HeaderReading>();
const HEADER_READINGS_CAP = 4096;

function headerReading(body: string): HeaderReading {
  const kept = HEADER_READINGS.get(body);
  if (kept !== undefined) {
    return kept;
  }
  if (HEADER_READINGS.size >= HEADER_READINGS_CAP) {
    HEADER_READINGS.clear();
  }
  const reading = readHeader(body);
  HEADER_READINGS.set(body, reading);
  return reading;
}

function readHeader(body: string): HeaderReading {
  for (const { span, source } of standaloneBlocks(body, parseMarkdown(body))) {
    const blockRuns = flattenMarkdown(source);
    const blockText = runsText(blockRuns).trim();
    if (blockText === "") {
      continue;
    }
    // A non-empty claim can only be this block's: a block before it with no words leaves a
    // blank line first in the flattened body, and `findingClaim` stops at the first line break.
    const claim = findingClaim(body);
    const words = runsText(claim).trim() === "" ? firstLineOfWords(blockRuns) : claim;
    return {
      words,
      wholeBlock: runsText(words).trim() === blockText ? span : null,
    };
  }
  return { words: [], wholeBlock: null };
}

/** The first line of a flattened block that holds a word: leading blank text skipped, then cut at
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
 * body to open by saying what the change does: the first block the Guide draws (a link definition
 * draws nothing), when that block is a paragraph, as `standaloneBlocks` cuts it — its source text
 * with the body's link definitions beside it — so it is drawn through the same document tier the
 * Guide draws it with, links and all. Null for a body that opens with a heading, a list, a figure
 * or nothing: a paragraph made up from those would be the app writing in the author's name. It is
 * read with the document parser the Guide's renderer uses, and with plain CommonMark when the body
 * does not parse as a document — the renderer's own fallback, so a body the Guide draws as plain
 * prose leads the same way here. */
export function summaryLead(overview: ReviewOverview): SummaryLead | null {
  if (overview.about !== undefined) {
    return { kind: "about", text: overview.about };
  }
  const parsed = parseDocument(overview.body);
  const tree = parsed.ok ? parsed.tree : parseMarkdown(overview.body);
  const first = standaloneBlocks(overview.body, tree)[0];
  return first?.node.type === "paragraph" ? { kind: "opening", text: first.source } : null;
}

/** A finding's body as its open row draws it, under the words the row's header already says: the
 * body less the one block those words are, when they are all of it (`headerReading`'s
 * `wholeBlock`), the body as written when they are only that block's first line or the header is
 * the place, and null when nothing would be left.
 *
 * Without it an open row said its first sentence twice — once in the header, once as the body's
 * block straight under it — which is most findings, since the authoring skill asks every body to
 * open with a claim on a line of its own. Dropping the block only when the header *is* that block
 * keeps every word the author wrote on screen: a paragraph whose first line is the header and
 * whose second goes on stays whole, because the header has only the first line.
 *
 * The cut is by the parser's offsets, as `standaloneBlocks`' is, and takes out only that block's own
 * source: what stands before it (a link definition, a rule, an empty fence, an image with no alt
 * text) and after it (the rest, and definitions the rest's reference-style links still need) is
 * kept as written. */
export function bodyAfterClaim(body: string): string | null {
  const { wholeBlock } = headerReading(body);
  if (wholeBlock === null) {
    return body;
  }
  const { start, end } = wholeBlock;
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
