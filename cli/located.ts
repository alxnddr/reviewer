import { placeSpelling } from "../src/shared/markdown";
import type { AnchorSpan } from "../src/shared/review";
import { REVIEW_JSON } from "../src/shared/review-files/names";
import {
  describeReviewFileProblem,
  type FileLocation,
  type ReviewFileProblem,
} from "../src/shared/review-files/problems";
import type { FileLocations, TextLocation } from "../src/shared/review-files/read";
import {
  describeProblem,
  describeWarning,
  type ProseSite,
  type ValidationProblem,
  type ValidationWarning,
} from "../src/tools/review-validator";

// Where in a review folder a problem sits, so `rvw check` and `rvw emit` print it as
// `<file>:<line>:<column> <kind> <message>` and an author opens the one file to fix.
//
// The folder's own problems (a bad name, bad front matter, a bad `at:`) already carry a file and
// a line from the core. The gate's do not: it judges the assembled review and names a field the
// way a JSON artifact has always been named — a dot-path (`layers[0].ranges[2]`), a layer's
// ordinal (`2.1`), a comment's anchor, and for prose a line and column inside the field's own
// string. This module turns each of those into the file and line where that text sits, through
// the map the core returns with every folder it reads (`FileLocations`: each field, the file and
// the line its text starts on). Pure: the texts it searches are handed in.
//
// The sentence after the location is `describeProblem`'s, unchanged, so the JSON form and the
// folder form say the same thing about the same mistake; it repeats the gate's own locator (the
// comment's anchor, `layer 2 description 3:1`), which is redundant beside the file but costs one
// clause and keeps one wording per problem.
//
// Two problems have no position inside their field: a reference the gate could not resolve
// carries only the link's target, and a range that does not place carries only its index. The
// first is found by searching the field's text for the target as written, the second by the
// range's own line; either falls back to the line the field starts on, never to a guess.

/** A problem as the folder form prints it and `--json` reports it: one flat record an agent can
 * act on without knowing which checker found it. `kind` is the checker's own kind. */
export type LocatedProblem = {
  readonly file: string;
  readonly line: number;
  readonly column: number;
  readonly kind: string;
  readonly message: string;
};

/** A layer as far as its prose goes: a draft's and a sealed review's layers both fit. */
export type ProseLayer = {
  readonly description?: string | undefined;
  readonly children: readonly ProseLayer[];
};

/** A comment as far as locating goes: its anchor and the one prose field the gate reads. */
export type ProseComment = AnchorSpan & { readonly postable?: string | undefined };

/** What the gate's problems are placed against: the core's map, and the review the folder spelt
 * (its comments in folder order, its layers, its overview body), whose texts are searched for a
 * reference the gate located only by target. */
export type FolderMap = {
  readonly locations: FileLocations;
  readonly comments: readonly ProseComment[];
  readonly layers: readonly ProseLayer[];
  readonly overviewBody: string | null;
};

/** Where nothing more precise is known: the file every folder has, which holds the range. */
const AT_REVIEW_JSON: FileLocation = { file: REVIEW_JSON, line: 1, column: 1 };

export function locatedFileProblem(problem: ReviewFileProblem): LocatedProblem {
  return {
    file: problem.file,
    line: problem.line,
    column: problem.column,
    kind: problem.kind,
    message: describeReviewFileProblem(problem),
  };
}

export function locatedProblem(problem: ValidationProblem, map: FolderMap): LocatedProblem {
  return {
    ...problemLocation(problem, map),
    kind: problem.kind,
    message: describeProblem(problem),
  };
}

export function locatedWarning(warning: ValidationWarning, map: FolderMap): LocatedProblem {
  return {
    ...warningLocation(warning, map),
    kind: warning.kind,
    message: describeWarning(warning),
  };
}

/** One line of text output: the location, then the kind, then the sentence. */
export function locatedLine(problem: LocatedProblem): string {
  return `${problem.file}:${problem.line}:${problem.column} ${problem.kind} ${problem.message}`;
}

function problemLocation(problem: ValidationProblem, map: FolderMap): FileLocation {
  switch (problem.kind) {
    case "invalidJson":
    case "missingPatch":
      return AT_REVIEW_JSON;
    case "schema":
      return fieldStart(map.locations, problem.path);
    case "commentAnchorOutdated":
    case "commentFileAbsent":
      return fieldStart(map.locations, commentField(map, problem.anchor));
    case "layerRangeOutdated":
    case "wholeFileRange":
      return fieldStart(map.locations, `${layerField(problem.layer)}.ranges[${problem.range - 1}]`);
    case "nestingTooDeep":
    case "layerWalksNothing":
      return fieldStart(map.locations, layerField(problem.layer));
    case "unresolvedLink":
    case "referenceNotAtHead":
    case "malformedReference":
      return reference(map, problem.site, problem.url);
    case "referenceOutdated":
      return reference(map, problem.site, placeSpelling(problem.anchor));
    case "documentSyntax":
    case "documentTag":
    case "tagLocationOutdated":
    case "tagLocationNotAtHead":
    case "diagramInvalid":
    case "chapterUnresolved":
    case "findingUnresolved":
    case "linkInLink":
      return insideField(map, siteField(map, problem.site), problem.line, problem.column);
  }
}

function warningLocation(warning: ValidationWarning, map: FolderMap): FileLocation {
  switch (warning.kind) {
    case "overviewLong":
      return fieldStart(map.locations, "overview.body");
    case "sliceLong":
    case "diagramFinding":
      return insideField(map, siteField(map, warning.site), warning.line, warning.column);
  }
}

/** The dot-path of the layer an ordinal names: `2.1` is `layers[1].children[0]`. */
export function layerField(ordinal: string): string {
  return ordinal
    .split(".")
    .map((position, depth) => `${depth === 0 ? "layers" : ".children"}[${Number(position) - 1}]`)
    .join("");
}

/** The dot-path of the first comment on exactly this anchor — the gate's only name for a comment.
 * Two comments on one anchor are told apart by nothing the gate reports, so the first is named. */
function commentField(map: FolderMap, anchor: AnchorSpan): string {
  const index = commentIndex(map, anchor);
  return index === -1 ? "comments" : `comments[${index}]`;
}

function commentIndex(map: FolderMap, anchor: AnchorSpan): number {
  return map.comments.findIndex(
    (comment) =>
      comment.file === anchor.file &&
      comment.side === anchor.side &&
      comment.startLine === anchor.startLine &&
      comment.endLine === anchor.endLine,
  );
}

/** The field a prose site is. */
function siteField(map: FolderMap, site: ProseSite): string {
  switch (site.at) {
    case "overview":
      return "overview.body";
    case "layer":
      return `${layerField(site.layer)}.description`;
    case "comment":
      return `${commentField(map, site.anchor)}.postable`;
  }
}

/** The last segment of a dot-path: `.key`, `["key"]` or `[3]`. */
const LAST_SEGMENT = /(?:\.[^.[\]]+|\[[^\]]*\])$/u;

/** Where the field at `path` starts, or its nearest located ancestor, else `review.json`. */
function fieldStart(locations: FileLocations, path: string): FileLocation {
  for (let at = path; ; at = at.replace(LAST_SEGMENT, "")) {
    const found = locations.get(at);
    if (found !== undefined) {
      return { ...found, column: 1 };
    }
    if (!LAST_SEGMENT.test(at)) {
      return AT_REVIEW_JSON;
    }
  }
}

/** A line and column inside a field's string, as a line and column in its file. */
function insideField(map: FolderMap, field: string, line: number, column: number): FileLocation {
  const start: TextLocation | undefined = map.locations.get(field);
  return start === undefined
    ? fieldStart(map.locations, field)
    : { file: start.file, line: start.line + line - 1, column };
}

/** A reference located by its target: the first `](target)` in the field's text, else the first
 * bare `target`, else the field's start. */
function reference(map: FolderMap, site: ProseSite, target: string): FileLocation {
  const field = siteField(map, site);
  const text = siteText(map, site);
  if (text === undefined) {
    return fieldStart(map.locations, field);
  }
  const linked = text.indexOf(`](${target})`);
  const offset = linked === -1 ? text.indexOf(target) : linked + 2;
  if (offset === -1) {
    return fieldStart(map.locations, field);
  }
  const before = text.slice(0, offset);
  const line = before.split("\n").length;
  const column = offset - before.lastIndexOf("\n");
  return insideField(map, field, line, column);
}

function siteText(map: FolderMap, site: ProseSite): string | undefined {
  switch (site.at) {
    case "overview":
      return map.overviewBody ?? undefined;
    case "layer":
      return layerAt(map.layers, site.layer)?.description;
    case "comment":
      return map.comments[commentIndex(map, site.anchor)]?.postable;
  }
}

function layerAt(layers: readonly ProseLayer[], ordinal: string): ProseLayer | undefined {
  let siblings = layers;
  let found: ProseLayer | undefined;
  for (const position of ordinal.split(".")) {
    found = siblings[Number(position) - 1];
    if (found === undefined) {
      return undefined;
    }
    siblings = found.children;
  }
  return found;
}
