import { placeSpelling } from "../src/shared/markdown";
import type { AnchorSpan } from "../src/shared/review";
import { REVIEW_JSON } from "../src/shared/review-files/names";
import {
  describeReviewFileProblem,
  type FileLocation,
  type ReviewFileProblem,
} from "../src/shared/review-files/problems";
import type { FileLocations, TextLocation } from "../src/shared/review-files/reading";
import { describeProblem, describeWarning } from "../src/tools/review-problem-text";
import type {
  DocumentSite,
  ProseSite,
  ValidationProblem,
  ValidationWarning,
} from "../src/tools/review-problems";
import { EXIT_PROBLEMS, type LocalContext } from "./context";
import { writeJson, type JsonLayout } from "./errors";
import { shownField } from "./shown-text";

export type LocatedProblem = {
  readonly file: string;
  readonly line: number;
  readonly column: number;
  readonly kind: string;
  readonly message: string;
};

type ProseLayer = {
  readonly description?: string | undefined;
  readonly children: readonly ProseLayer[];
};

type ProseComment = AnchorSpan & { readonly postable?: string | undefined };

export type FolderMap = {
  readonly locations: FileLocations;
  readonly comments: readonly ProseComment[];
  readonly layers: readonly ProseLayer[];
  readonly overviewBody: string | null;
};

type MapSource = {
  readonly comments: readonly ProseComment[];
  readonly layers: readonly ProseLayer[];
  readonly overview?: { readonly body: string } | null | undefined;
};

export function folderMapOf(locations: FileLocations, source: MapSource): FolderMap {
  return {
    locations,
    comments: source.comments,
    layers: source.layers,
    overviewBody: source.overview?.body ?? null,
  };
}

export function writeProblems(
  context: LocalContext,
  header: string,
  located: readonly LocatedProblem[],
): void {
  context.process.stderr.write(`${header}\n`);
  for (const problem of located) {
    context.process.stderr.write(`${locatedLine(problem)}\n`);
  }
}

export function writeRefusal(
  context: LocalContext,
  layout: JsonLayout | null,
  header: string,
  located: readonly LocatedProblem[],
): void {
  context.process.exitCode = EXIT_PROBLEMS;
  if (layout === null) {
    writeProblems(context, header, located);
  } else {
    writeJson(context, { ok: false, located }, layout);
  }
}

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

export function locatedProblems(
  problems: readonly ValidationProblem[],
  map: FolderMap,
): LocatedProblem[] {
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

export function locatedLine(problem: LocatedProblem): string {
  return `${shownField(problem.file, MAX_SHOWN_PATH)}:${problem.line}:${problem.column} ${problem.kind} ${shownField(problem.message)}`;
}

const MAX_SHOWN_PATH = 160;

function problemLocation(problem: ValidationProblem, map: FolderMap, repeat: number): FileLocation {
  switch (problem.kind) {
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
      return reference(map, repeat, { site: problem.site, target: problem.url, form: "link" });
    case "malformedReference":
      return reference(map, repeat, {
        site: problem.site,
        target: problem.url,
        form: problem.why === "definition" ? "definition" : "link",
      });
    case "referenceOutdated":
      return reference(map, repeat, {
        site: problem.site,
        target: placeSpelling(problem.anchor),
        form: "link",
      });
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

function layerField(ordinal: string): string {
  return ordinal
    .split(".")
    .map((position, depth) => `${depth === 0 ? "layers" : ".children"}[${Number(position) - 1}]`)
    .join("");
}

function commentField(map: FolderMap, anchor: AnchorSpan, repeat: number): string {
  const indexes = commentIndexes(map, anchor);
  const index = indexes[Math.min(repeat, indexes.length - 1)];
  return index === undefined ? "comments" : `comments[${index}]`;
}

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

function siteField(site: DocumentSite): string {
  return site.at === "overview" ? "overview.body" : `${layerField(site.layer)}.description`;
}

const LAST_SEGMENT = /(?:\.[^.[\]]+|\[[^\]]*\])$/u;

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

function insideField(map: FolderMap, field: string, line: number, column: number): FileLocation {
  const start: TextLocation | undefined = map.locations.get(field);
  return start === undefined
    ? fieldStart(map.locations, field)
    : { file: start.file, line: start.line + line - 1, column };
}

type SiteText = { readonly field: string; readonly text: string | undefined };

type ReferenceForm = "link" | "definition";

const FORM_NEEDLE: Record<ReferenceForm, { before: string; after: string }> = {
  link: { before: "](", after: ")" },
  definition: { before: "]: ", after: "" },
};

function endsTarget(text: string, end: number): boolean {
  const next = text[end];
  return next === undefined || next === "\n" || next === " " || next === "\t";
}

type ReferenceAt = {
  readonly site: ProseSite;
  readonly target: string;
  readonly form: ReferenceForm;
};

function reference(
  map: FolderMap,
  repeat: number,
  { site, target, form }: ReferenceAt,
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
