import * as z from "zod";
import {
  ARTIFACT_JSON_FORMAT,
  parseArtifactBytes,
  walkLayerInputs,
  type AnchorSpan,
  type ReviewArtifact,
  type ReviewComment,
  type ReviewLayerInput,
  type ReviewSide,
} from "../shared/review";
import { resolveAnchor } from "../shared/diff/anchor";
import { hunkSpan } from "../shared/diff/walk";
import {
  ANALYSIS_CACHE_KEY,
  filesByAnchorPath,
  parsePatch,
  type PatchFile,
} from "../shared/diff/patch";
import {
  parseMarkdown,
  placeSpelling,
  proseReferences,
  treeReferences,
  type MalformedForm,
  type ProseReferences,
  type ReferenceSpan,
} from "../shared/markdown";
import {
  documentTags,
  nestedLinks,
  parseDocument,
  rawTagOf,
  type DocumentLinkKind,
} from "../shared/document";
import {
  chapterMatches,
  findingMatches,
  findingOverlaps,
  isTagName,
  readTag,
  tagChapters,
  tagFindings,
  tagLocations,
  type DocumentTag,
  type LocatedAttribute,
  type TagIssue,
  type TagName,
} from "../shared/document-components";
import {
  diagramFences,
  type DiagramCheckers,
  type DiagramFinding,
  type DiagramLanguage,
} from "../shared/diagrams";
import { isHeadPath, type HeadLookup } from "../shared/head-file";
import { MAX_LAYER_DEPTH } from "../shared/layers";
import type { Root } from "mdast";
import { OVERVIEW_WORD_BUDGET, overviewProseWords } from "./review-words";

export type ProseSite =
  | { at: "overview" }
  | { at: "layer"; layer: string }
  | { at: "comment"; anchor: AnchorSpan };

export type DocumentSite = Extract<ProseSite, { at: "overview" | "layer" }>;

export type PlaceableSpan = { startLine: number; endLine: number };

export type HeadMiss =
  | { why: "absent" }
  | { why: "binary" }
  | { why: "beyond"; lines: number }
  | { why: "tooLarge"; bytes: number; limit: number }
  | { why: "oldSide" }
  | { why: "noCheckout" };

export type ValidationProblem =
  | { kind: "invalidJson"; message: string }
  | { kind: "schema"; path: string; message: string }
  | { kind: "missingPatch" }
  | { kind: "commentAnchorOutdated"; anchor: AnchorSpan; nearestHunks: PlaceableSpan[] }
  | { kind: "commentFileAbsent"; anchor: AnchorSpan }
  | {
      kind: "layerRangeOutdated";
      layer: string;
      range: number;
      anchor: AnchorSpan;
      nearestHunks: PlaceableSpan[] | null;
    }
  | {
      kind: "wholeFileRange";
      layer: string;
      range: number;
      file: string;
      miss: { why: "absent"; renamedTo: string | null } | { why: "noLines" };
    }
  | { kind: "nestingTooDeep"; layer: string; depth: number }
  | { kind: "layerWalksNothing"; layer: string }
  | { kind: "becauseWithoutVerdict" }
  | { kind: "unresolvedLink"; site: ProseSite; label: string; url: string; path: string }
  | {
      kind: "referenceOutdated";
      site: ProseSite;
      anchor: AnchorSpan;
      nearestHunks: PlaceableSpan[];
    }
  | {
      kind: "referenceNotAtHead";
      site: ProseSite;
      label: string;
      url: string;
      path: string;
      rev: string;
      miss: Exclude<HeadMiss, { why: "noCheckout" }>;
    }
  | {
      kind: "malformedReference";
      site: ProseSite;
      label: string;
      url: string;
      why: MalformedForm;
    }
  | { kind: "documentSyntax"; site: DocumentSite; line: number; column: number; message: string }
  | {
      kind: "documentTag";
      site: DocumentSite;
      line: number;
      column: number;
      tag: string | null;
      issue: TagIssue;
    }
  | {
      kind: "tagLocationOutdated";
      site: DocumentSite;
      line: number;
      column: number;
      tag: TagName;
      attribute: string;
      anchor: AnchorSpan;
      nearestHunks: PlaceableSpan[] | null;
    }
  | {
      kind: "tagLocationNotAtHead";
      site: DocumentSite;
      line: number;
      column: number;
      tag: TagName;
      attribute: string;
      anchor: AnchorSpan;
      rev: string | null;
      miss: HeadMiss;
    }
  | {
      kind: "diagramInvalid";
      site: DocumentSite;
      line: number;
      column: number;
      language: DiagramLanguage;
      message: string;
    }
  | {
      kind: "chapterUnresolved";
      site: DocumentSite;
      line: number;
      column: number;
      tag: TagName;
      attribute: string;
      label: string;
      layers: string[];
      nearest: string | null;
    }
  | {
      kind: "findingUnresolved";
      site: DocumentSite;
      line: number;
      column: number;
      tag: TagName;
      attribute: string;
      anchor: AnchorSpan;
      matches: AnchorSpan[];
      overlapping: AnchorSpan[];
      onFile: AnchorSpan[];
    }
  | {
      kind: "linkInLink";
      site: DocumentSite;
      line: number;
      column: number;
      inner: DocumentLinkKind;
      outer: DocumentLinkKind;
    };

export type ValidationDeps = { diagrams?: DiagramCheckers; head?: HeadLookup };

export type ValidationWarning =
  | { kind: "overviewLong"; words: number; budget: number }
  | {
      kind: "sliceLong";
      tag: CodeFigureTag;
      site: DocumentSite;
      line: number;
      column: number;
      lines: number;
      budget: number;
    }
  | {
      kind: "diagramFinding";
      site: DocumentSite;
      line: number;
      column: number;
      language: DiagramLanguage;
      finding: DiagramFinding;
    };

export type CodeFigureTag = "Diff" | "Code" | "Compare";

export type ValidationReport = { ok: true } | { ok: false; problems: ValidationProblem[] };

export type ParsedArtifact =
  | { ok: true; artifact: ReviewArtifact }
  | { ok: false; problems: ValidationProblem[] };

export function parseReviewArtifact(bytes: string): ParsedArtifact {
  const parsed = parseArtifactBytes(bytes);
  if (!parsed.ok) {
    return { ok: false, problems: parsed.issues.map(problemOfIssue) };
  }

  const structural = validateOutline(parsed.artifact.layers);
  if (structural.length > 0) {
    return { ok: false, problems: structural };
  }

  return { ok: true, artifact: parsed.artifact };
}

export function problemOfIssue(issue: z.core.$ZodIssue): ValidationProblem {
  return issue.code === "invalid_format" && issue.format === ARTIFACT_JSON_FORMAT
    ? { kind: "invalidJson", message: issue.message }
    : { kind: "schema", path: z.core.toDotPath(issue.path), message: issue.message };
}

export function validateOutline(layers: readonly ReviewLayerInput[]): ValidationProblem[] {
  const problems: ValidationProblem[] = [];
  const reaching = reachingLayers(layers);

  for (const { layer, ordinal, depth } of walkLayerInputs(layers)) {
    if (depth === MAX_LAYER_DEPTH + 1) {
      problems.push({ kind: "nestingTooDeep", layer: ordinal, depth });
    }
    if (!reaching.has(layer)) {
      problems.push({ kind: "layerWalksNothing", layer: ordinal });
    }
  }

  return problems;
}

export function validateOverview(keys: {
  readonly verdict?: string | undefined;
  readonly because?: string | undefined;
}): ValidationProblem[] {
  return keys.because !== undefined && keys.verdict === undefined
    ? [{ kind: "becauseWithoutVerdict" }]
    : [];
}

function reachingLayers(layers: readonly ReviewLayerInput[]): ReadonlySet<ReviewLayerInput> {
  const reaching = new Set<ReviewLayerInput>();
  const visit = (layer: ReviewLayerInput): boolean => {
    let reaches = layer.ranges.length > 0;
    for (const child of layer.children) {
      reaches = visit(child) || reaches;
    }
    if (reaches) {
      reaching.add(layer);
    }
    return reaches;
  };
  for (const layer of layers) {
    visit(layer);
  }
  return reaching;
}

export function validatePlacement(
  artifact: ReviewArtifact,
  patch: string,
  deps: ValidationDeps = {},
): ValidationProblem[] {
  const files = parsePatch(patch, ANALYSIS_CACHE_KEY);
  if (files.length === 0) {
    return [{ kind: "missingPatch" }];
  }

  const byPath = new Map(files.map((file) => [file.path, file]));
  const problems: ValidationProblem[] = [];
  const chapters: Chapter[] = walkLayerInputs(artifact.layers).map(({ layer, ordinal }) => ({
    label: layer.label,
    ordinal,
  }));
  const fields: FieldContext = { byPath, deps, chapters, comments: artifact.comments };

  if (artifact.overview !== undefined) {
    collectDocumentProblems({ at: "overview" }, artifact.overview.body, fields, problems);
    problems.push(...validateOverview(artifact.overview));
  }

  const commentFiles = filesByAnchorPath(files);
  for (const comment of artifact.comments) {
    const file = commentFiles.get(comment.file);
    if (file === undefined) {
      problems.push({ kind: "commentFileAbsent", anchor: pickAnchor(comment) });
      continue;
    }
    if (resolveAnchor(comment, { kind: "derived", file: file.fileDiff }).status === "outdated") {
      problems.push({
        kind: "commentAnchorOutdated",
        anchor: pickAnchor(comment),
        nearestHunks: nearestHunks(file, comment),
      });
    }
  }

  for (const comment of artifact.comments) {
    if (comment.postable !== undefined) {
      collectReferenceProblems(
        { at: "comment", anchor: pickAnchor(comment) },
        proseReferences(comment.postable),
        byPath,
        deps,
        problems,
      );
    }
  }

  for (const { layer, ordinal } of walkLayerInputs(artifact.layers)) {
    for (const [index, range] of layer.ranges.entries()) {
      const file = byPath.get(range.file) ?? null;
      const resolution = resolveAnchor(range, { kind: "derived", file: file?.fileDiff ?? null });
      if (resolution.status === "outdated") {
        problems.push({
          kind: "layerRangeOutdated",
          layer: ordinal,
          range: index + 1,
          anchor: pickAnchor(range),
          nearestHunks: file === null ? null : nearestHunks(file, range),
        });
      }
    }
    if (layer.description !== undefined) {
      collectDocumentProblems({ at: "layer", layer: ordinal }, layer.description, fields, problems);
    }
  }

  return problems;
}

function collectReferenceProblems(
  site: ProseSite,
  { references, malformed }: ProseReferences,
  byPath: ReadonlyMap<string, PatchFile>,
  deps: ValidationDeps,
  problems: ValidationProblem[],
): void {
  for (const reference of malformed) {
    problems.push({
      kind: "malformedReference",
      site,
      label: reference.label,
      url: reference.url,
      why: reference.why,
    });
  }
  for (const reference of references) {
    const file = byPath.get(reference.path);
    if (file === undefined && deps.head !== undefined) {
      const miss = headMiss(deps.head, reference.path, reference.span);
      if (miss !== undefined && miss.why !== "noCheckout") {
        problems.push({
          kind: "referenceNotAtHead",
          site,
          label: reference.label,
          url: reference.url,
          path: reference.path,
          rev: deps.head.rev,
          miss,
        });
      }
      continue;
    }
    if (file === undefined) {
      problems.push({
        kind: "unresolvedLink",
        site,
        label: reference.label,
        url: reference.url,
        path: reference.path,
      });
      continue;
    }
    if (reference.span === null) {
      continue;
    }
    const anchor = { file: reference.path, ...reference.span };
    if (resolveAnchor(anchor, { kind: "derived", file: file.fileDiff }).status === "outdated") {
      problems.push({
        kind: "referenceOutdated",
        site,
        anchor: pickAnchor(anchor),
        nearestHunks: nearestHunks(file, anchor),
      });
    }
  }
}

type Chapter = { label: string; ordinal: string };

type FieldContext = {
  byPath: ReadonlyMap<string, PatchFile>;
  deps: ValidationDeps;
  chapters: readonly Chapter[];
  comments: readonly ReviewComment[];
};

function collectDocumentProblems(
  site: DocumentSite,
  prose: string,
  { byPath, deps, chapters, comments }: FieldContext,
  problems: ValidationProblem[],
): void {
  const parsed = parseDocument(prose);
  if (!parsed.ok) {
    problems.push({ kind: "documentSyntax", site, ...parsed.failure });
    collectReferenceProblems(site, proseReferences(prose), byPath, deps, problems);
    collectDiagramProblems(site, parseMarkdown(prose), deps, problems);
    return;
  }
  collectDiagramProblems(site, parsed.tree, deps, problems);
  for (const tag of documentTags(parsed.tree)) {
    const reading = readTag(rawTagOf(tag));
    const line = tag.position?.start.line ?? 1;
    const column = tag.position?.start.column ?? 1;
    if (!reading.ok) {
      problems.push({
        kind: "documentTag",
        site,
        line,
        column,
        tag: reading.name,
        issue: reading.issue,
      });
      continue;
    }
    for (const located of tagLocations(reading.tag)) {
      const problem = locationProblem(located, byPath, deps);
      if (problem !== undefined) {
        problems.push({
          site,
          line,
          column,
          tag: reading.tag.name,
          attribute: located.attribute,
          anchor: locatedAnchor(located),
          ...problem,
        });
      }
    }
    for (const named of tagChapters(reading.tag)) {
      const matches = chapterMatches(chapters, named.label);
      if (matches.length !== 1) {
        problems.push({
          kind: "chapterUnresolved",
          site,
          line,
          column,
          tag: reading.tag.name,
          attribute: named.attribute,
          label: named.label,
          layers: matches.map((chapter) => chapter.ordinal),
          nearest: matches.length === 0 ? nearestChapter(chapters, named.label) : null,
        });
      }
    }
    for (const named of tagFindings(reading.tag)) {
      const matches = findingMatches(comments, named.location);
      if (matches.length !== 1) {
        const anchor = { file: named.location.path, ...named.location.span };
        const overlapping =
          matches.length === 0
            ? findingOverlaps(comments, named.location)
                .map((comment) => pickAnchor(comment))
                .toSorted((a, b) => a.startLine - b.startLine)
                .slice(0, MAX_LISTED_COMMENTS)
            : [];
        problems.push({
          kind: "findingUnresolved",
          site,
          line,
          column,
          tag: reading.tag.name,
          attribute: named.attribute,
          anchor,
          matches: matches.map((comment) => pickAnchor(comment)),
          overlapping,
          onFile:
            matches.length === 0 && overlapping.length === 0
              ? comments
                  .filter((comment) => comment.file === anchor.file && comment.side === anchor.side)
                  .map((comment) => pickAnchor(comment))
                  .toSorted((a, b) => a.startLine - b.startLine)
                  .slice(0, MAX_LISTED_COMMENTS)
              : [],
        });
      }
    }
  }
  for (const nested of nestedLinks(parsed.tree)) {
    problems.push({ kind: "linkInLink", site, ...nested });
  }
  collectReferenceProblems(site, treeReferences(parsed.tree), byPath, deps, problems);
}

function nearestChapter(chapters: readonly Chapter[], label: string): string | null {
  const fold = (value: string): string => value.trim().replaceAll(/\s+/gu, " ").toLowerCase();
  const wanted = fold(label);
  const near = new Set(
    chapters.filter((chapter) => fold(chapter.label) === wanted).map((chapter) => chapter.label),
  );
  return near.size === 1 ? ([...near][0] ?? null) : null;
}

function collectDiagramProblems(
  site: DocumentSite,
  tree: Root,
  deps: ValidationDeps,
  problems: ValidationProblem[],
): void {
  for (const fence of diagramFences(tree)) {
    const check = deps.diagrams?.[fence.language]?.(fence.source);
    if (check !== undefined && !check.ok) {
      problems.push({
        kind: "diagramInvalid",
        site,
        line: check.line === null ? fence.line : fence.line + check.line,
        column:
          check.line === null || check.column === undefined
            ? fence.column
            : fence.column + check.column - 1,
        language: fence.language,
        message: check.message,
      });
    }
  }
}

function locatedAnchor({ location }: LocatedAttribute): AnchorSpan {
  return { file: location.path, ...location.span };
}

type LocationFault =
  | { kind: "tagLocationOutdated"; nearestHunks: PlaceableSpan[] | null }
  | { kind: "tagLocationNotAtHead"; rev: string | null; miss: HeadMiss };

function placesInHunk(file: PatchFile | undefined, anchor: AnchorSpan): boolean {
  return (
    file !== undefined &&
    resolveAnchor(anchor, { kind: "derived", file: file.fileDiff }).status === "placed"
  );
}

function locationProblem(
  located: LocatedAttribute,
  byPath: ReadonlyMap<string, PatchFile>,
  deps: ValidationDeps,
): LocationFault | undefined {
  const anchor = locatedAnchor(located);
  switch (located.rule) {
    case "hunk": {
      const file = byPath.get(anchor.file);
      if (file === undefined) {
        return { kind: "tagLocationOutdated", nearestHunks: null };
      }
      return resolveAnchor(anchor, { kind: "derived", file: file.fileDiff }).status === "placed"
        ? undefined
        : { kind: "tagLocationOutdated", nearestHunks: nearestHunks(file, anchor) };
    }
    case "head": {
      const miss = headMiss(deps.head, located.location.path, located.location.span);
      return miss === undefined
        ? undefined
        : { kind: "tagLocationNotAtHead", rev: deps.head?.rev ?? null, miss };
    }
    case "lines": {
      const file = byPath.get(anchor.file);
      if (placesInHunk(file, anchor)) {
        return undefined;
      }
      if (anchor.side === "deletions") {
        return {
          kind: "tagLocationOutdated",
          nearestHunks: file === undefined ? null : nearestHunks(file, anchor),
        };
      }
      const miss = headMiss(deps.head, located.location.path, located.location.span);
      return miss === undefined
        ? undefined
        : { kind: "tagLocationNotAtHead", rev: deps.head?.rev ?? null, miss };
    }
  }
}

function headMiss(
  lookup: HeadLookup | undefined,
  path: string,
  span: ReferenceSpan | null,
): HeadMiss | undefined {
  if (lookup === undefined) {
    return { why: "noCheckout" };
  }
  if (span?.side === "deletions") {
    return { why: "oldSide" };
  }
  if (!isHeadPath(path)) {
    return { why: "absent" };
  }
  const file = lookup.read(path);
  switch (file.kind) {
    case "unread":
      return undefined;
    case "absent":
      return { why: "absent" };
    case "binary":
      return span === null ? undefined : { why: "binary" };
    case "tooLarge":
      return { why: "tooLarge", bytes: file.bytes, limit: file.limit };
    case "text":
      return span === null || span.endLine <= file.lines
        ? undefined
        : { why: "beyond", lines: file.lines };
  }
}

export const DIFF_SLICE_LINE_BUDGET = 40;

export function reviewWarnings(
  artifact: ReviewArtifact,
  deps: ValidationDeps = {},
): ValidationWarning[] {
  const warnings: ValidationWarning[] = [];
  if (artifact.overview !== undefined) {
    const words = overviewProseWords(artifact.overview.body);
    if (words > OVERVIEW_WORD_BUDGET) {
      warnings.push({ kind: "overviewLong", words, budget: OVERVIEW_WORD_BUDGET });
    }
    collectTagWarnings({ at: "overview" }, artifact.overview.body, deps, warnings);
  }
  for (const { layer, ordinal } of walkLayerInputs(artifact.layers)) {
    if (layer.description !== undefined) {
      collectTagWarnings({ at: "layer", layer: ordinal }, layer.description, deps, warnings);
    }
  }
  return warnings;
}

function collectTagWarnings(
  site: DocumentSite,
  prose: string,
  deps: ValidationDeps,
  warnings: ValidationWarning[],
): void {
  const parsed = parseDocument(prose);
  if (!parsed.ok) {
    return;
  }
  for (const fence of diagramFences(parsed.tree)) {
    const check = deps.diagrams?.[fence.language]?.(fence.source);
    for (const finding of check?.ok === true ? check.findings : []) {
      warnings.push({
        kind: "diagramFinding",
        site,
        line: fence.line + finding.line,
        column: fence.column,
        language: fence.language,
        finding,
      });
    }
  }
  for (const tag of documentTags(parsed.tree)) {
    const reading = readTag(rawTagOf(tag));
    const figure = reading.ok ? figureLength(reading.tag) : null;
    if (figure !== null && figure.lines > DIFF_SLICE_LINE_BUDGET) {
      warnings.push({
        kind: "sliceLong",
        tag: figure.tag,
        site,
        line: tag.position?.start.line ?? 1,
        column: tag.position?.start.column ?? 1,
        lines: figure.lines,
        budget: DIFF_SLICE_LINE_BUDGET,
      });
    }
  }
}

function figureLength(tag: DocumentTag): { tag: CodeFigureTag; lines: number } | null {
  const length = (span: ReferenceSpan): number => span.endLine - span.startLine + 1;
  switch (tag.name) {
    case "Callout":
    case "Chapter":
    case "Finding":
      return null;
    case "Diff":
    case "Code":
      return { tag: tag.name, lines: length(tag.attributes.at.span) };
    case "Compare":
      return {
        tag: tag.name,
        lines: Math.max(length(tag.attributes.left.span), length(tag.attributes.right.span)),
      };
  }
}

const MAX_NEAREST_HUNKS = 4;

function nearestHunks(file: PatchFile, anchor: AnchorSpan): PlaceableSpan[] {
  const side: ReviewSide = anchor.side;
  const distance = (span: PlaceableSpan): number =>
    Math.max(0, span.startLine - anchor.endLine, anchor.startLine - span.endLine);
  return file.fileDiff.hunks
    .map((hunk) => hunkSpan(hunk, side))
    .filter((span) => span.end >= span.start)
    .map((span) => ({ startLine: span.start, endLine: span.end }))
    .toSorted((a, b) => distance(a) - distance(b))
    .slice(0, MAX_NEAREST_HUNKS)
    .toSorted((a, b) => a.startLine - b.startLine);
}

function pickAnchor(source: AnchorSpan): AnchorSpan {
  return {
    file: source.file,
    side: source.side,
    startLine: source.startLine,
    endLine: source.endLine,
  };
}

export function describeProblem(problem: ValidationProblem): string {
  switch (problem.kind) {
    case "invalidJson":
      return `not valid JSON: ${problem.message}`;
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

const MAX_LISTED_COMMENTS = 4;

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
      return `the file has ${miss.lines} line${miss.lines === 1 ? "" : "s"} — name lines inside it`;
    case "oldSide":
      return "an unchanged file has one side — drop the @deletions suffix";
    case "tooLarge":
      return `the file is ${miss.bytes} bytes, more than the ${miss.limit} Reviewer reads — name it in backticks instead`;
    case "noCheckout":
      return "there is no checkout to read it from — check the review where its repository is";
  }
}

function wholeFileHint(
  miss: Extract<ValidationProblem, { kind: "wholeFileRange" }>["miss"],
): string {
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
  const distance = (span: PlaceableSpan): number =>
    Math.max(0, span.startLine - anchor.endLine, anchor.startLine - span.endLine);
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
