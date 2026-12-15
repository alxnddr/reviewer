import type { AnchorSpan } from "../shared/review";
import { placeSpelling, type MalformedForm } from "../shared/markdown";
import type { DocumentLinkKind } from "../shared/document";
import { isTagName, type TagIssue } from "../shared/document-components";
import type { DiagramFinding } from "../shared/diagrams";
import { MAX_LAYER_DEPTH } from "../shared/layers";
import { countLabel } from "../shared/plural";
import type {
  HeadMiss,
  PlaceableSpan,
  ProseSite,
  ValidationProblem,
  ValidationWarning,
  WholeFileMiss,
} from "./review-problems";
import { spanDistance } from "./review-placement";

export function describeProblem(problem: ValidationProblem): string {
  switch (problem.kind) {
    case "schema":
      return `schema: ${problem.path === "" ? "(root)" : problem.path} — ${problem.message}`;
    case "missingPatch":
      return "no diff to place anchors against — the range has no changes";
    case "commentAnchorOutdated":
      return `comment anchor does not place in the diff: ${locator(problem.anchor)}${hunkHint(problem.anchor, problem.nearestHunks)}`;
    case "commentFileAbsent":
      return `comment references a file absent from the diff: ${locator(problem.anchor)}`;
    case "layerRangeOutdated":
      return `layer ${problem.layer}, range ${problem.range} does not place in the diff: ${locator(problem.anchor)}${hunkHint(problem.anchor, problem.nearestHunks)}`;
    case "wholeFileRange":
      return `layer ${problem.layer}, range ${problem.range} names the whole of ${problem.file}, ${wholeFileHint(problem.miss)}`;
    case "nestingTooDeep":
      return `layer ${problem.layer} is ${problem.depth} levels deep — nesting stops at ${MAX_LAYER_DEPTH}`;
    case "layerWalksNothing":
      return `layer ${problem.layer} walks no code: it has no ranges, and nothing under it has any`;
    case "becauseWithoutVerdict":
      return "the overview's because is the reason for a verdict, and it has none — set verdict, or remove because";
    case "unresolvedLink":
      return `${proseAt(problem.site)} links [${problem.label}](${problem.url}) — ${problem.path} is not in the diff`;
    case "referenceOutdated":
      return `${proseAt(problem.site)} references a line range that does not place in the diff: ${locator(problem.anchor)}${hunkHint(problem.anchor, problem.nearestHunks)}`;
    case "referenceNotAtHead":
      return `${proseAt(problem.site)} links [${problem.label}](${problem.url}) — ${problem.path} is not in the diff, so it is read at the head (${revLabel(problem.rev)}): ${headMissHint(problem.miss)}`;
    case "malformedReference":
      return `${proseAt(problem.site)} ${malformedHint(problem.why, problem.label, problem.url)}`;
    case "documentSyntax":
      return `${proseAt(problem.site)} ${problem.line}:${problem.column} does not parse: ${problem.message}${syntaxHint(problem.message)}`;
    case "documentTag":
      return `${proseAt(problem.site)} ${problem.line}:${problem.column} ${tagIssueHint(problem.tag, problem.issue)}`;
    case "tagLocationOutdated":
      return `${proseAt(problem.site)} ${problem.line}:${problem.column} <${problem.tag}> ${problem.attribute} does not place in the diff: ${locator(problem.anchor)}${hunkHint(problem.anchor, problem.nearestHunks)}`;
    case "tagLocationNotAtHead":
      return `${proseAt(problem.site)} ${problem.line}:${problem.column} <${problem.tag}> ${problem.attribute} is read at the head${problem.rev === null ? "" : ` (${revLabel(problem.rev)})`}: ${locator(problem.anchor)} — ${headMissHint(problem.miss)}`;
    case "diagramInvalid":
      return `${proseAt(problem.site)} ${problem.line}:${problem.column} the ${problem.language} diagram does not draw: ${problem.message}`;
    case "chapterUnresolved":
      return `${proseAt(problem.site)} ${problem.line}:${problem.column} <${problem.tag}> ${problem.attribute}='${problem.label}' ${chapterHint(problem.layers, problem.nearest)}`;
    case "findingUnresolved":
      return `${proseAt(problem.site)} ${problem.line}:${problem.column} <${problem.tag}> ${problem.attribute}='${locator(problem.anchor)}' ${findingHint(problem.anchor, problem.matches, problem.overlapping, problem.onFile)}`;
    case "linkInLink":
      return `${proseAt(problem.site)} ${problem.line}:${problem.column} ${linkPhrase(problem.inner)} sits inside ${linkPhrase(problem.outer)} — one click goes one place: a link's words are plain text, so move it out beside the other`;
  }
}

function linkPhrase(kind: DocumentLinkKind): string {
  switch (kind) {
    case "link":
      return "a [label](…) link";
    case "Chapter":
      return "a <Chapter>";
  }
}

function chapterHint(layers: readonly string[], nearest: string | null): string {
  if (layers.length === 0) {
    return nearest === null
      ? "names no layer — write a layer's label exactly as it is in layers[].label"
      : `names no layer — the label is '${nearest}', written exactly`;
  }
  return `names ${layers.length} layers (${layers.join(", ")}) — a chapter is linked by a label one layer carries; make the labels distinct`;
}

function findingHint(
  place: AnchorSpan,
  matches: readonly AnchorSpan[],
  overlapping: readonly AnchorSpan[],
  onFile: readonly AnchorSpan[],
): string {
  const spans = (anchors: readonly AnchorSpan[]): string =>
    anchors.map((anchor) => `${anchor.startLine}-${anchor.endLine}`).join(", ");
  if (matches.length > 0) {
    return `matches ${matches.length} comments on that very anchor — a <Finding> cannot tell them apart; merge them, or point the prose at one with a reference instead`;
  }
  const [only] = overlapping;
  if (overlapping.length === 1 && only !== undefined) {
    const relation =
      place.startLine >= only.startLine && place.endLine <= only.endLine
        ? "it is inside"
        : "it overlaps";
    return `is no comment's anchor — ${relation} the comment at ${spans(overlapping)}; write at='${placeSpelling(only)}', the comment's own first and last line`;
  }
  if (overlapping.length > 1) {
    return `is no comment's anchor — it overlaps the comments at ${spans(overlapping)}; write the anchor of the one you mean exactly, its first and last line`;
  }
  return onFile.length === 0
    ? "matches no comment — no comment is anchored on that file and side; a <Finding> names one of this review's comments by its anchor (file, side, lines)"
    : `matches no comment — the comments on that file and side are at ${spans(onFile)}; write one's anchor exactly, its first and last line`;
}

function headMissHint(miss: HeadMiss): string {
  switch (miss.why) {
    case "absent":
      return "there is no file at that path there — a path is repo-relative, and a file's name from before a rename is not at the head";
    case "binary":
      return "the file is binary and has no lines — link the whole file, without a line suffix";
    case "beyond":
      return `the file has ${countLabel(miss.lines, "line")} — name lines inside it`;
    case "oldSide":
      return "an unchanged file has one side — drop the @deletions suffix";
    case "tooLarge":
      return `the file is ${miss.bytes} bytes, more than the ${miss.limit} Reviewer reads — name it in backticks instead`;
    case "noCheckout":
      return "there is no checkout to read it from — check the review where its repository is";
  }
}

function wholeFileHint(miss: WholeFileMiss): string {
  switch (miss.why) {
    case "absent":
      return miss.renamedTo === null
        ? "which is not in the diff — `rvw diff --json` lists the files that are"
        : `which is not in the diff under that name — it was renamed; name it by its new path, ${miss.renamedTo}`;
    case "noLines":
      return "which has no lines in the diff to range over (a binary, a pure rename, or a mode change) — leave it out of the ranges";
  }
}

function revLabel(rev: string): string {
  return /^[0-9a-f]{40,64}$/u.test(rev) ? rev.slice(0, 12) : rev;
}

export function describeWarning(warning: ValidationWarning): string {
  switch (warning.kind) {
    case "overviewLong":
      return `the overview body is ${warning.words} words of prose (paragraphs, list items and callout text — not headings, tables, code, diagrams or tag attributes) — past about ${warning.budget} it is skimmed, not read, so move detail into the layer descriptions it is about; ${warning.budget} is a default, and a prompt that asks for a longer overview may exceed it`;
    case "sliceLong":
      return `${proseAt(warning.site)} ${warning.line}:${warning.column} <${warning.tag}> shows ${warning.lines} lines — past about ${warning.budget} a slice is the file, not a figure; cut it to the lines that make the point and let the reader open the rest`;
    case "diagramFinding":
      return `${proseAt(warning.site)} ${warning.line}:${warning.column} ${warning.language} diagram: ${diagramFindingHint(warning.finding)}`;
  }
}

function diagramFindingHint(finding: DiagramFinding): string {
  switch (finding.kind) {
    case "layout":
      return `${finding.message} (${finding.check}) — it is drawn as written; fix the source, or turn the check off with \`diagram checks: (${finding.check}: off)\``;
    case "color":
      return `${finding.key}: ${finding.value} is a colour written by hand, which stays that colour on every theme the reader may use — write a theme colour instead (theme-primary, theme-fill, theme-border, theme-line, theme-muted, …)`;
    case "link":
      return "a url: is not followed in Reviewer, which draws a diagram as a picture — put the link in the prose around the diagram instead";
  }
}

function syntaxHint(message: string): string {
  // These regexes key on micromark-extension-mdx-jsx's message wording.
  if (/^Unexpected character `["']` \(U\+002[27]\) (?:in|after|before) attribute/u.test(message)) {
    return " — a quote ended the attribute value early: inside '…' write an apostrophe as &apos; (or &#39;), inside \"…\" a double quote as &quot;, or switch the value to the other quote; there is no backslash escape";
  }
  const unclosed = /closing tag for `<([^>`]*)>`/u.exec(message)?.[1];
  if (unclosed !== undefined && isTagName(unclosed)) {
    return ` — close it with </${unclosed}> on a line of its own (or write it self-closing, <${unclosed} … />, if it holds nothing)`;
  }
  return unclosed !== undefined ||
    /(?:before|in|after) (?:local |member )?(?:attribute )?name\b/u.test(message)
    ? " — in this prose `<` opens a component tag: put code in backticks, write a literal one as \\<, and a link as [text](url); HTML is not accepted"
    : "";
}

function tagIssueHint(name: string | null, issue: TagIssue): string {
  const tag = name === null ? "<>" : `<${name}>`;
  switch (issue.kind) {
    case "unknownTag":
      return `${tag} is not a component — \`rvw components\` lists the ones there are`;
    case "htmlTag":
      return `${tag} is HTML, which this prose does not take — write markdown, or a component from \`rvw components\`; a literal < goes in backticks or as \\<`;
    case "fragment":
      return "<>…</> is a fragment, not a component — write the content without it";
    case "expressionAttribute":
      return `${tag} ${issue.attribute}={…} is an expression; attribute values are quoted strings: ${issue.attribute}="…" (or '…' inside a JSON string)`;
    case "spreadAttribute":
      return `${tag} {...} is a spread; write each attribute as name="value"`;
    case "valuelessAttribute":
      return `${tag} ${issue.attribute} has no value; write ${issue.attribute}="…"`;
    case "duplicateAttribute":
      return `${tag} sets ${issue.attribute} twice`;
    case "styleAttribute":
      return `${tag} takes no ${issue.attribute} — components carry no class or style; the app draws them`;
    case "badAttributes":
      return `${tag} ${issue.issues.join("; ")}`;
    case "placement":
      return issue.expected === "block"
        ? `${tag} is a block: start it on a line of its own, not inside a sentence`
        : `${tag} sits inside a sentence and holds only inline text, not blocks`;
    case "unexpectedChildren":
      return `${tag} takes no content — write it self-closing: ${tag.slice(0, -1)} … />`;
  }
}

function malformedHint(why: MalformedForm, label: string, url: string): string {
  switch (why) {
    case "suffix":
      return `links [${label}](${url}) — a line reference reads path:12, path:12-20 or path:12-20@deletions`;
    case "definition":
      return `defines [${label}]: ${url} — write the reference inline: [label](path:lines)`;
  }
}

function proseAt(site: ProseSite): string {
  switch (site.at) {
    case "overview":
      return "overview body";
    case "layer":
      return `layer ${site.layer} description`;
    case "comment":
      return `postable of the comment at ${locator(site.anchor)}`;
  }
}

function hunkHint(anchor: AnchorSpan, hunks: readonly PlaceableSpan[] | null): string {
  if (hunks === null) {
    return " — that file is not in the diff";
  }
  const place = nearestPlace(anchor, hunks);
  if (place === null) {
    return " — that file has no hunk on that side";
  }
  const spans = hunks.map((span) => `${span.startLine}-${span.endLine}`).join(", ");
  const why = place.fit === "inside" ? "its lines inside the nearest hunk" : "hunk extent";
  return ` — it must sit inside one hunk; nearest on that side: ${spans}; did you mean \`${placeSpelling(place.anchor)}\` (${why})`;
}

export function nearestPlace(
  anchor: AnchorSpan,
  hunks: readonly PlaceableSpan[],
): { anchor: AnchorSpan; fit: "inside" | "extent" } | null {
  const distance = (span: PlaceableSpan): number => spanDistance(anchor, span);
  const shared = (span: PlaceableSpan): number =>
    Math.min(anchor.endLine, span.endLine) - Math.max(anchor.startLine, span.startLine);
  const nearer = (a: PlaceableSpan, b: PlaceableSpan): boolean =>
    distance(a) < distance(b) || (distance(a) === distance(b) && shared(a) > shared(b));
  let nearest: PlaceableSpan | null = null;
  for (const span of hunks) {
    if (nearest === null || nearer(span, nearest)) {
      nearest = span;
    }
  }
  if (nearest === null) {
    return null;
  }
  const { file, side } = anchor;
  if (distance(nearest) > 0) {
    return { anchor: { file, side, ...nearest }, fit: "extent" };
  }
  return {
    anchor: {
      file,
      side,
      startLine: Math.max(anchor.startLine, nearest.startLine),
      endLine: Math.min(anchor.endLine, nearest.endLine),
    },
    fit: "inside",
  };
}

function locator(anchor: AnchorSpan): string {
  return `${anchor.file} ${anchor.side} ${anchor.startLine}-${anchor.endLine}`;
}
