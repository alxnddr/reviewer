import type { Root, RootContent } from "mdast";
import {
  discardOf,
  isDiscarded,
  tallyDiscards,
  type CommentDiscard,
  type CommentDiscards,
} from "../../../shared/comment-discard";
import { clamp } from "../../../shared/clamp";
import type { PostedCommentState } from "../../../shared/github-posting";
import { firstLayerCovering } from "../../../shared/layers";
import {
  findingClaim,
  flattenMarkdown,
  parseMarkdown,
  type PlainRun,
} from "../../../shared/markdown";
import { parseDocument } from "../../../shared/document";
import { commentLocation } from "../../../shared/line-span";
import { baseName } from "../../../shared/path-name";
import {
  CommentSeverity,
  type Comment,
  type ReviewLayer,
  type ReviewOverview,
  type ReviewVerdict,
} from "../../../shared/review";
import type { CommentNavEntry } from "./diff/comment-navigation";
import { postedStateOf, type PostingState } from "./github-posting";

export type SeverityGroup = CommentSeverity | "unranked";

const SEVERITY_GROUPS: readonly SeverityGroup[] = [...CommentSeverity.options, "unranked"];

export type SummaryRow = {
  comment: Comment;
  claim: readonly PlainRun[];
  place: string;
  location: string;
  layerId: string | null;
  discard: CommentDiscard | null;
  posted: PostedCommentState | null;
  outdated: boolean;
};

type SummaryGroup = { severity: SeverityGroup; rows: readonly SummaryRow[] };

type SeverityCount = { severity: SeverityGroup; count: number };

export type SummaryModel = {
  ranked: boolean;
  groups: readonly SummaryGroup[];
  discarded: readonly SummaryRow[];
  counts: readonly SeverityCount[];
  total: number;
  open: number;
  order: readonly Comment["id"][];
  verdict: SummaryVerdict | null;
  lead: SummaryLead | null;
};

export type SummaryVerdict = { verdict: ReviewVerdict; because: string | null };

export type SummaryLead = { kind: "about"; text: string } | { kind: "opening"; text: string };

export type SummaryInput = {
  overview: ReviewOverview;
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

export function stepInOrder(
  order: readonly Comment["id"][],
  current: Comment["id"] | null,
  direction: 1 | -1,
): Comment["id"] | null {
  const at = current === null ? -1 : order.indexOf(current);
  if (at === -1) {
    return (direction === 1 ? order[0] : order.at(-1)) ?? null;
  }
  return order[clamp(at + direction, 0, order.length - 1)] ?? null;
}

export function nextOpenFinding(
  order: readonly Comment["id"][],
  isOpen: (id: Comment["id"]) => boolean,
  marked: Comment["id"],
): Comment["id"] | null {
  const at = order.indexOf(marked);
  const below = order.slice(at + 1).find((id) => isOpen(id));
  return below ?? order.slice(0, Math.max(at, 0)).findLast((id) => isOpen(id)) ?? null;
}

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
    place: baseName(location),
    location,
    layerId: firstLayerCovering(layers, comment)?.id ?? null,
    discard: discardOf(discards, comment),
    posted: postedStateOf(posting, comment.id),
    outdated: entry.status === "outdated",
  };
}

function rowWords(body: string, location: string): readonly PlainRun[] {
  const { words } = headerReading(body);
  return words.length > 0 ? words : [{ code: true, text: location }];
}

type SourceSpan = { start: number; end: number };

type StandaloneBlock = { node: RootContent; span: SourceSpan; source: string };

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

type HeaderReading = { words: readonly PlainRun[]; wholeBlock: SourceSpan | null };

// Cached per body text: the page rebuilds every row on each visit.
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
    const claim = findingClaim(body);
    const words = runsText(claim).trim() === "" ? firstLineOfWords(blockRuns) : claim;
    return {
      words,
      wholeBlock: runsText(words).trim() === blockText ? span : null,
    };
  }
  return { words: [], wholeBlock: null };
}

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

export function summaryVerdict(overview: ReviewOverview): SummaryVerdict | null {
  return overview.verdict === undefined
    ? null
    : { verdict: overview.verdict, because: overview.because ?? null };
}

export function summaryLead(overview: ReviewOverview): SummaryLead | null {
  if (overview.about !== undefined) {
    return { kind: "about", text: overview.about };
  }
  const parsed = parseDocument(overview.body);
  const tree = parsed.ok ? parsed.tree : parseMarkdown(overview.body);
  const first = standaloneBlocks(overview.body, tree)[0];
  return first?.node.type === "paragraph" ? { kind: "opening", text: first.source } : null;
}

export function bodyAfterClaim(body: string): string | null {
  const { wholeBlock } = headerReading(body);
  if (wholeBlock === null) {
    return body;
  }
  const { start, end } = wholeBlock;
  const rest = [
    body.slice(0, start).trim(),
    body.slice(end).replace(LEADING_BLANK_LINES, "").trimEnd(),
  ]
    .filter((part) => part !== "")
    .join("\n\n");
  return parseMarkdown(rest).children.every((block) => block.type === "definition") ? null : rest;
}

// Only blank lines are trimmed after the cut, so a following indented code block keeps its indent.
const LEADING_BLANK_LINES = /^(?:[ \t]*\r?\n)+/u;

function runsText(runs: readonly PlainRun[]): string {
  return runs.map((run) => run.text).join("");
}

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

export function countPhrase({ severity, count }: SeverityCount): string {
  return `${count} ${groupTitle(severity).toLowerCase()}`;
}
