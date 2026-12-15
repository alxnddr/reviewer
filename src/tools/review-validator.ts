import * as z from "zod";
import {
  ReviewArtifact,
  walkLayerInputs,
  type ReviewComment,
  type ReviewLayerInput,
} from "../shared/review";
import { resolveAnchor } from "../shared/diff/anchor";
import {
  ANALYSIS_CACHE_KEY,
  filesByAnchorPath,
  parsePatch,
  type PatchFile,
} from "../shared/diff/patch";
import { proseReferences } from "../shared/markdown";
import { MAX_LAYER_DEPTH } from "../shared/layers";
import type { ValidationDeps, ValidationProblem } from "./review-problems";
import { nearestHunks, pickAnchor, referenceProblems, type PatchContext } from "./review-placement";
import { documentProblems, type FieldContext } from "./review-document-check";

type ParsedArtifact =
  | { ok: true; artifact: ReviewArtifact }
  | { ok: false; problems: ValidationProblem[] };

export function parseReviewArtifact(candidate: unknown): ParsedArtifact {
  const parsed = ReviewArtifact.safeParse(candidate);
  if (!parsed.success) {
    return {
      ok: false,
      problems: parsed.error.issues.map((issue) => ({
        kind: "schema",
        path: z.core.toDotPath(issue.path),
        message: issue.message,
      })),
    };
  }
  const structural = validateOutline(parsed.data.layers);
  return structural.length > 0
    ? { ok: false, problems: structural }
    : { ok: true, artifact: parsed.data };
}

function validateOutline(layers: readonly ReviewLayerInput[]): ValidationProblem[] {
  const problems: ValidationProblem[] = [];
  const reaching = reachingLayers(layers);
  for (const { layer, ordinal, depth } of walkLayerInputs(layers)) {
    // Only the shallowest layer past the cap: deeper ones are too deep only because of it.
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
  const context: FieldContext = {
    byPath: new Map(files.map((file) => [file.path, file])),
    deps,
    chapters: walkLayerInputs(artifact.layers).map(({ layer, ordinal }) => ({
      label: layer.label,
      ordinal,
    })),
    comments: artifact.comments,
  };
  const overview =
    artifact.overview === undefined
      ? []
      : [
          ...documentProblems({ at: "overview" }, artifact.overview.body, context),
          ...validateOverview(artifact.overview),
        ];
  return [
    ...overview,
    ...commentProblems(artifact.comments, files),
    ...artifact.comments.flatMap((comment) => postableProblems(comment, context)),
    ...layerProblems(artifact.layers, context),
  ];
}

function commentProblems(
  comments: readonly ReviewComment[],
  files: readonly PatchFile[],
): ValidationProblem[] {
  // Comments resolve through either name of a renamed file, as the app's comment surface does;
  // ranges and references by current path only, as its layer scroll does.
  const commentFiles = filesByAnchorPath(files);
  return comments.flatMap((comment): ValidationProblem[] => {
    const file = commentFiles.get(comment.file);
    if (file === undefined) {
      return [{ kind: "commentFileAbsent", anchor: pickAnchor(comment) }];
    }
    return resolveAnchor(comment, { kind: "derived", file: file.fileDiff }).status === "outdated"
      ? [
          {
            kind: "commentAnchorOutdated",
            anchor: pickAnchor(comment),
            nearestHunks: nearestHunks(file, comment),
          },
        ]
      : [];
  });
}

function postableProblems(comment: ReviewComment, context: PatchContext): ValidationProblem[] {
  return comment.postable === undefined
    ? []
    : referenceProblems(
        { at: "comment", anchor: pickAnchor(comment) },
        proseReferences(comment.postable),
        context,
      );
}

function layerProblems(
  layers: readonly ReviewLayerInput[],
  context: FieldContext,
): ValidationProblem[] {
  return walkLayerInputs(layers).flatMap(({ layer, ordinal }) => [
    ...layer.ranges.flatMap((range, index): ValidationProblem[] => {
      const file = context.byPath.get(range.file) ?? null;
      const resolution = resolveAnchor(range, { kind: "derived", file: file?.fileDiff ?? null });
      return resolution.status === "outdated"
        ? [
            {
              kind: "layerRangeOutdated",
              layer: ordinal,
              range: index + 1,
              anchor: pickAnchor(range),
              nearestHunks: file === null ? null : nearestHunks(file, range),
            },
          ]
        : [];
    }),
    ...(layer.description === undefined
      ? []
      : documentProblems({ at: "layer", layer: ordinal }, layer.description, context)),
  ]);
}
