import type { Root } from "mdast";
import type { ReferenceSpan } from "../shared/markdown";
import { documentTags, parseDocument, rawTagOf } from "../shared/document";
import { readTag, type DocumentTag } from "../shared/document-components";
import { diagramFences } from "../shared/diagrams";
import { walkLayerInputs, type ReviewArtifact } from "../shared/review";
import { OVERVIEW_WORD_BUDGET, overviewProseWords } from "./review-words";
import type {
  CodeFigureTag,
  DocumentSite,
  ValidationDeps,
  ValidationWarning,
} from "./review-problems";

export const DIFF_SLICE_LINE_BUDGET = 40;

export function reviewWarnings(
  artifact: ReviewArtifact,
  deps: ValidationDeps = {},
): ValidationWarning[] {
  const overview = artifact.overview;
  const words = overview === undefined ? 0 : overviewProseWords(overview.body);
  return [
    ...(words > OVERVIEW_WORD_BUDGET
      ? [{ kind: "overviewLong" as const, words, budget: OVERVIEW_WORD_BUDGET }]
      : []),
    ...(overview === undefined ? [] : fieldWarnings({ at: "overview" }, overview.body, deps)),
    ...walkLayerInputs(artifact.layers).flatMap(({ layer, ordinal }) =>
      layer.description === undefined
        ? []
        : fieldWarnings({ at: "layer", layer: ordinal }, layer.description, deps),
    ),
  ];
}

function fieldWarnings(
  site: DocumentSite,
  prose: string,
  deps: ValidationDeps,
): ValidationWarning[] {
  const parsed = parseDocument(prose);
  return parsed.ok
    ? [...diagramWarnings(site, parsed.tree, deps), ...sliceWarnings(site, parsed.tree)]
    : [];
}

function diagramWarnings(
  site: DocumentSite,
  tree: Root,
  deps: ValidationDeps,
): ValidationWarning[] {
  return diagramFences(tree).flatMap((fence) => {
    const check = deps.diagrams?.[fence.language]?.(fence.source);
    return (check?.ok === true ? check.findings : []).map(
      (finding): ValidationWarning => ({
        kind: "diagramFinding",
        site,
        line: fence.line + finding.line,
        column: fence.column,
        language: fence.language,
        finding,
      }),
    );
  });
}

function sliceWarnings(site: DocumentSite, tree: Root): ValidationWarning[] {
  return documentTags(tree).flatMap((tag): ValidationWarning[] => {
    const reading = readTag(rawTagOf(tag));
    const figure = reading.ok ? figureLength(reading.tag) : null;
    if (figure === null || figure.lines <= DIFF_SLICE_LINE_BUDGET) {
      return [];
    }
    return [
      {
        kind: "sliceLong",
        tag: figure.tag,
        site,
        line: tag.position?.start.line ?? 1,
        column: tag.position?.start.column ?? 1,
        lines: figure.lines,
        budget: DIFF_SLICE_LINE_BUDGET,
      },
    ];
  });
}

type FigureLength = { tag: CodeFigureTag; lines: number };

function figureLength(tag: DocumentTag): FigureLength | null {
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
