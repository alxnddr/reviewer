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
  type DocumentSite,
  type ProseSite,
  type ValidationProblem,
  type ValidationWarning,
} from "../src/tools/review-validator";
import { shownField } from "./shown-text";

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
//
// A comment the gate names only by its anchor, and two comments may share one. The gate walks the
// comments in order and reports each the same way, so identical reports are told apart by count:
// the second report of a problem is the second comment on that anchor it could be about (for an
// anchor that does not place, the second comment on it; for a dead reference, the second place
// among those comments' postables where that target is written). That is why the gate's problems
// are located as one list, `locatedProblems`, and never one at a time.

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

/** The gate's problems, each where it sits, in the order the gate reported them. */
export function locatedProblems(
  problems: readonly ValidationProblem[],
  map: FolderMap,
): LocatedProblem[] {
  // How many times each report has been seen: the gate's problems are plain data, so one that
  // repeats another field for field is the same finding about the next thing it could name.
  const seen = new Map<string, number>();
  return problems.map((problem) => {
    const key = JSON.stringify(problem);
    const repeat = seen.get(key) ?? 0;
    seen.set(key, repeat + 1);
    return {
      ...problemLocation(problem, map, repeat),
      kind: problem.kind,
      message: describeProblem(problem),
    };
  });
}

export function locatedWarning(warning: ValidationWarning, map: FolderMap): LocatedProblem {
  return {
    ...warningLocation(warning, map),
    kind: warning.kind,
    message: describeWarning(warning),
  };
}

/** One line of text output: the location, then the kind, then the sentence. The file name and
 * the sentence may quote someone else's text, so both are cleaned to stay on this one line
 * (`cli/shown-text.ts`); `--json` reports the record exact. */
export function locatedLine(problem: LocatedProblem): string {
  return `${shownField(problem.file, MAX_SHOWN_PATH)}:${problem.line}:${problem.column} ${problem.kind} ${shownField(problem.message)}`;
}

/** The longest file name a problem line prints, as long as any name the grammar reads. */
const MAX_SHOWN_PATH = 160;

/** `repeat` is how many identical reports came before this one (the header says why). */
function problemLocation(problem: ValidationProblem, map: FolderMap, repeat: number): FileLocation {
  switch (problem.kind) {
    case "invalidJson":
    case "missingPatch":
      return AT_REVIEW_JSON;
    case "schema":
      return fieldStart(map.locations, problem.path);
    case "commentAnchorOutdated":
    case "commentFileAbsent":
      return fieldStart(map.locations, commentField(map, problem.anchor, repeat));
    case "layerRangeOutdated":
    case "wholeFileRange":
      return fieldStart(map.locations, `${layerField(problem.layer)}.ranges[${problem.range - 1}]`);
    case "nestingTooDeep":
    case "layerWalksNothing":
      return fieldStart(map.locations, layerField(problem.layer));
    case "becauseWithoutVerdict":
      return fieldStart(map.locations, "overview.because");
    case "unresolvedLink":
    case "referenceNotAtHead":
      return reference(map, problem.site, problem.url, repeat, "link");
    case "malformedReference":
      return reference(
        map,
        problem.site,
        problem.url,
        repeat,
        problem.why === "definition" ? "definition" : "link",
      );
    case "referenceOutdated":
      return reference(map, problem.site, placeSpelling(problem.anchor), repeat, "link");
    case "documentSyntax":
    case "documentTag":
    case "tagLocationOutdated":
    case "tagLocationNotAtHead":
    case "diagramInvalid":
    case "chapterUnresolved":
    case "findingUnresolved":
    case "linkInLink":
      return insideField(map, siteField(problem.site), problem.line, problem.column);
  }
}

function warningLocation(warning: ValidationWarning, map: FolderMap): FileLocation {
  switch (warning.kind) {
    case "overviewLong":
      return fieldStart(map.locations, "overview.body");
    case "sliceLong":
    case "diagramFinding":
      return insideField(map, siteField(warning.site), warning.line, warning.column);
  }
}

/** The dot-path of the layer an ordinal names: `2.1` is `layers[1].children[0]`. */
export function layerField(ordinal: string): string {
  return ordinal
    .split(".")
    .map((position, depth) => `${depth === 0 ? "layers" : ".children"}[${Number(position) - 1}]`)
    .join("");
}

/** The dot-path of the `repeat`-th comment on exactly this anchor (the last one, past them all). */
function commentField(map: FolderMap, anchor: AnchorSpan, repeat: number): string {
  const indexes = commentIndexes(map, anchor);
  const index = indexes[Math.min(repeat, indexes.length - 1)];
  return index === undefined ? "comments" : `comments[${index}]`;
}

/** Every comment on exactly this anchor — the gate's only name for a comment — in folder order. */
function commentIndexes(map: FolderMap, anchor: AnchorSpan): number[] {
  return map.comments.flatMap((comment, index) =>
    comment.file === anchor.file &&
    comment.side === anchor.side &&
    comment.startLine === anchor.startLine &&
    comment.endLine === anchor.endLine
      ? [index]
      : [],
  );
}

/** The field a document-tier site is: the overview's body or a layer's description. */
function siteField(site: DocumentSite): string {
  return site.at === "overview" ? "overview.body" : `${layerField(site.layer)}.description`;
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

/** A prose field the gate may have read a reference in: its dot-path and its text. */
type SiteText = { readonly field: string; readonly text: string | undefined };

/** How a reference was written: inline, `[label](target)`, or as a reference-style definition,
 * `[label]: target`. */
type ReferenceForm = "link" | "definition";

/** The spelling each form is searched for first. A definition's target runs to the end of its
 * line or to a title after a space, so what follows it is checked rather than spelt:
 * `]: nope.txt:1` must not match the start of `]: nope.txt:10`. */
const FORM_NEEDLE: Record<ReferenceForm, { before: string; after: string }> = {
  link: { before: "](", after: ")" },
  definition: { before: "]: ", after: "" },
};

/** Whether a definition's target ends where the match does. */
function endsTarget(text: string, end: number): boolean {
  const next = text[end];
  return next === undefined || next === "\n" || next === " " || next === "\t";
}

/** A reference located by its target: the `repeat`-th place it is written in its own form across
 * the texts the site can mean, else the `repeat`-th bare `target`, else the start of the first of
 * those fields. The form matters once the texts are several postables: a definition in one and the
 * same target linked inline in another are two problems, and searching both for `](target)` put the
 * definition's problem on the other postable's link. */
function reference(
  map: FolderMap,
  site: ProseSite,
  target: string,
  repeat: number,
  form: ReferenceForm,
): FileLocation {
  const texts = siteTexts(map, site);
  const spelt = FORM_NEEDLE[form];
  const needle = `${spelt.before}${target}${spelt.after}`;
  const written = occurrences(texts, needle, spelt.before.length).filter(
    (at) => form === "link" || endsTarget(at.text, at.offset + target.length),
  );
  const found = written.length > 0 ? written : occurrences(texts, target, 0);
  const at = found[Math.min(repeat, found.length - 1)];
  if (at === undefined) {
    return fieldStart(map.locations, texts[0]?.field ?? "comments");
  }
  const before = at.text.slice(0, at.offset);
  const line = before.split("\n").length;
  const column = at.offset - before.lastIndexOf("\n");
  return insideField(map, at.field, line, column);
}

/** Every place `needle` is written in `texts`, in order, each at `skip` characters into it. */
function occurrences(
  texts: readonly SiteText[],
  needle: string,
  skip: number,
): { field: string; text: string; offset: number }[] {
  const found: { field: string; text: string; offset: number }[] = [];
  for (const { field, text } of texts) {
    if (text === undefined) {
      continue;
    }
    for (let at = text.indexOf(needle); at !== -1; at = text.indexOf(needle, at + 1)) {
      found.push({ field, text, offset: at + skip });
    }
  }
  return found;
}

/** The texts a site can mean: one for the overview and a layer; for a comment, the postable of
 * every comment on its anchor. */
function siteTexts(map: FolderMap, site: ProseSite): SiteText[] {
  switch (site.at) {
    case "overview":
      return [{ field: "overview.body", text: map.overviewBody ?? undefined }];
    case "layer":
      return [
        {
          field: `${layerField(site.layer)}.description`,
          text: layerAt(map.layers, site.layer)?.description,
        },
      ];
    case "comment":
      return commentIndexes(map, site.anchor).map((index) => ({
        field: `comments[${index}].postable`,
        text: map.comments[index]?.postable,
      }));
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
