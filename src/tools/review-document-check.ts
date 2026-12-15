import type { Root } from "mdast";
import type { AnchorSpan, ReviewComment } from "../shared/review";
import { parseMarkdown, proseReferences, treeReferences } from "../shared/markdown";
import { documentTags, nestedLinks, parseDocument, rawTagOf } from "../shared/document";
import {
  chapterMatches,
  findingMatches,
  findingOverlaps,
  readTag,
  tagChapters,
  tagFindings,
  tagLocations,
  type DocumentTag,
  type LocatedAttribute,
} from "../shared/document-components";
import { diagramFences } from "../shared/diagrams";
import type { DocumentSite, HeadMiss, PlaceableSpan, ValidationProblem } from "./review-problems";
import {
  headMiss,
  nearestHunks,
  pickAnchor,
  placesInHunk,
  referenceProblems,
  type PatchContext,
} from "./review-placement";

type Chapter = { label: string; ordinal: string };

export type FieldContext = PatchContext & {
  chapters: readonly Chapter[];
  comments: readonly ReviewComment[];
};

type TagSite = { site: DocumentSite; line: number; column: number };

export const MAX_LISTED_COMMENTS = 4;

export function documentProblems(
  site: DocumentSite,
  prose: string,
  context: FieldContext,
): ValidationProblem[] {
  const parsed = parseDocument(prose);
  if (!parsed.ok) {
    return [
      { kind: "documentSyntax", site, ...parsed.failure },
      ...referenceProblems(site, proseReferences(prose), context),
      ...diagramProblems(site, parseMarkdown(prose), context),
    ];
  }
  return [
    ...diagramProblems(site, parsed.tree, context),
    ...documentTags(parsed.tree).flatMap((tag) =>
      tagProblems(
        {
          site,
          line: tag.position?.start.line ?? 1,
          column: tag.position?.start.column ?? 1,
        },
        readTag(rawTagOf(tag)),
        context,
      ),
    ),
    ...nestedLinks(parsed.tree).map(
      (nested): ValidationProblem => ({ kind: "linkInLink", site, ...nested }),
    ),
    ...referenceProblems(site, treeReferences(parsed.tree), context),
  ];
}

function tagProblems(
  at: TagSite,
  reading: ReturnType<typeof readTag>,
  context: FieldContext,
): ValidationProblem[] {
  if (!reading.ok) {
    return [{ kind: "documentTag", ...at, tag: reading.name, issue: reading.issue }];
  }
  return [
    ...tagLocationProblems(at, reading.tag, context),
    ...chapterProblems(at, reading.tag, context.chapters),
    ...findingProblems(at, reading.tag, context.comments),
  ];
}

function tagLocationProblems(
  at: TagSite,
  tag: DocumentTag,
  context: PatchContext,
): ValidationProblem[] {
  return tagLocations(tag).flatMap((located): ValidationProblem[] => {
    const fault = locationFault(located, context);
    return fault === undefined
      ? []
      : [
          {
            ...at,
            tag: tag.name,
            attribute: located.attribute,
            anchor: locatedAnchor(located),
            ...fault,
          },
        ];
  });
}

function chapterProblems(
  at: TagSite,
  tag: DocumentTag,
  chapters: readonly Chapter[],
): ValidationProblem[] {
  return tagChapters(tag).flatMap((named): ValidationProblem[] => {
    const matches = chapterMatches(chapters, named.label);
    if (matches.length === 1) {
      return [];
    }
    return [
      {
        kind: "chapterUnresolved",
        ...at,
        tag: tag.name,
        attribute: named.attribute,
        label: named.label,
        layers: matches.map((chapter) => chapter.ordinal),
        nearest: matches.length === 0 ? nearestChapter(chapters, named.label) : null,
      },
    ];
  });
}

function listedAnchors(comments: readonly ReviewComment[]): AnchorSpan[] {
  return comments
    .map((comment) => pickAnchor(comment))
    .toSorted((a, b) => a.startLine - b.startLine)
    .slice(0, MAX_LISTED_COMMENTS);
}

function findingProblems(
  at: TagSite,
  tag: DocumentTag,
  comments: readonly ReviewComment[],
): ValidationProblem[] {
  return tagFindings(tag).flatMap((named): ValidationProblem[] => {
    const matches = findingMatches(comments, named.location);
    if (matches.length === 1) {
      return [];
    }
    const anchor = { file: named.location.path, ...named.location.span };
    const overlapping =
      matches.length === 0 ? listedAnchors(findingOverlaps(comments, named.location)) : [];
    const onFile =
      matches.length === 0 && overlapping.length === 0
        ? listedAnchors(
            comments.filter(
              (comment) => comment.file === anchor.file && comment.side === anchor.side,
            ),
          )
        : [];
    return [
      {
        kind: "findingUnresolved",
        ...at,
        tag: tag.name,
        attribute: named.attribute,
        anchor,
        matches: matches.map((comment) => pickAnchor(comment)),
        overlapping,
        onFile,
      },
    ];
  });
}

function nearestChapter(chapters: readonly Chapter[], label: string): string | null {
  const fold = (value: string): string => value.trim().replaceAll(/\s+/gu, " ").toLowerCase();
  const wanted = fold(label);
  const near = new Set(
    chapters.filter((chapter) => fold(chapter.label) === wanted).map((chapter) => chapter.label),
  );
  return near.size === 1 ? ([...near][0] ?? null) : null;
}

function diagramProblems(
  site: DocumentSite,
  tree: Root,
  { deps }: PatchContext,
): ValidationProblem[] {
  return diagramFences(tree).flatMap((fence): ValidationProblem[] => {
    const check = deps.diagrams?.[fence.language]?.(fence.source);
    if (check === undefined || check.ok) {
      return [];
    }
    return [
      {
        kind: "diagramInvalid",
        site,
        line: check.line === null ? fence.line : fence.line + check.line,
        // Offset by the fence's own column: a fence in a list item is indented.
        column:
          check.line === null || check.column === undefined
            ? fence.column
            : fence.column + check.column - 1,
        language: fence.language,
        message: check.message,
      },
    ];
  });
}

function locatedAnchor({ location }: LocatedAttribute): AnchorSpan {
  return { file: location.path, ...location.span };
}

type LocationFault =
  | { kind: "tagLocationOutdated"; nearestHunks: PlaceableSpan[] | null }
  | { kind: "tagLocationNotAtHead"; rev: string | null; miss: HeadMiss };

function notAtHead(located: LocatedAttribute, { deps }: PatchContext): LocationFault | undefined {
  const miss = headMiss(deps.head, located.location.path, located.location.span);
  return miss === undefined
    ? undefined
    : { kind: "tagLocationNotAtHead", rev: deps.head?.rev ?? null, miss };
}

function locationFault(
  located: LocatedAttribute,
  context: PatchContext,
): LocationFault | undefined {
  const anchor = locatedAnchor(located);
  const file = context.byPath.get(anchor.file);
  const outdated = (): LocationFault => ({
    kind: "tagLocationOutdated",
    nearestHunks: file === undefined ? null : nearestHunks(file, anchor),
  });
  switch (located.rule) {
    case "hunk":
      return placesInHunk(file, anchor) ? undefined : outdated();
    case "head":
      return notAtHead(located, context);
    case "lines":
      if (placesInHunk(file, anchor)) {
        return undefined;
      }
      return anchor.side === "deletions" ? outdated() : notAtHead(located, context);
  }
}
