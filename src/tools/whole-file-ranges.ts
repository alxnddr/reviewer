import type { ReviewSide } from "../shared/review";
import type { PatchFile } from "../shared/diff/patch";
import { hunkSpan } from "../shared/diff/walk";
import type { ValidationProblem } from "./review-problems";

type ExpandedIndex = readonly { readonly authored: number; readonly placeholder: boolean }[];

type WholeFileExpansion = {
  readonly layers: unknown;
  readonly problems: readonly ValidationProblem[];
  readonly restore: (problems: readonly ValidationProblem[]) => ValidationProblem[];
};

const SIDES: readonly ReviewSide[] = ["deletions", "additions"];
const LINE_KEYS = ["side", "startLine", "endLine"] as const;

export function expandWholeFileRanges(
  layers: unknown,
  files: readonly PatchFile[],
): WholeFileExpansion {
  const byPath = new Map(files.map((file) => [file.path, file]));
  const renamed = new Map(
    files.flatMap((file) =>
      file.previousPath === null ? [] : [[file.previousPath, file.path] as const],
    ),
  );
  const problems: ValidationProblem[] = [];
  const indices = new Map<string, ExpandedIndex>();

  const expandRanges = (ranges: readonly unknown[], ordinal: string): unknown[] => {
    const out: unknown[] = [];
    const index: { authored: number; placeholder: boolean }[] = [];
    let expandedAny = false;
    for (const [position, range] of ranges.entries()) {
      const authored = position + 1;
      if (!isWholeFileRange(range)) {
        out.push(range);
        index.push({ authored, placeholder: false });
        continue;
      }
      expandedAny = true;
      const file = byPath.get(range.file);
      const spans = file === undefined ? [] : fileSpans(file);
      if (spans.length > 0) {
        for (const [at, span] of spans.entries()) {
          out.push(at === 0 ? { ...range, ...span } : { file: range.file, ...span });
          index.push({ authored, placeholder: false });
        }
        continue;
      }
      if (files.length > 0) {
        problems.push({
          kind: "wholeFileRange",
          layer: ordinal,
          range: authored,
          file: range.file,
          miss:
            file === undefined
              ? { why: "absent", renamedTo: renamed.get(range.file) ?? null }
              : { why: "noLines" },
        });
      }
      // A placeholder keeps the outline's shape, so the layer does not also report walking nothing.
      out.push({ ...range, side: "additions", startLine: 1, endLine: 1 });
      index.push({ authored, placeholder: true });
    }
    if (expandedAny) {
      indices.set(ordinal, index);
    }
    return out;
  };

  const expandLayers = (siblings: readonly unknown[], prefix: string): unknown[] =>
    siblings.map((layer, position) => {
      if (!isRecord(layer)) {
        return layer;
      }
      const ordinal = prefix === "" ? String(position + 1) : `${prefix}.${position + 1}`;
      let next: Record<string, unknown> = layer;
      if (Array.isArray(layer["ranges"])) {
        next = { ...next, ranges: expandRanges(layer["ranges"], ordinal) };
      }
      if (Array.isArray(layer["children"])) {
        next = { ...next, children: expandLayers(layer["children"], ordinal) };
      }
      return next;
    });

  const expanded = Array.isArray(layers) ? expandLayers(layers, "") : layers;

  const restore = (gate: readonly ValidationProblem[]): ValidationProblem[] =>
    gate.flatMap((problem): ValidationProblem[] => {
      if (problem.kind === "layerRangeOutdated") {
        const entry = indices.get(problem.layer)?.[problem.range - 1];
        if (entry === undefined) {
          return [problem];
        }
        return entry.placeholder ? [] : [{ ...problem, range: entry.authored }];
      }
      if (problem.kind === "schema") {
        return [{ ...problem, path: restorePath(problem.path, indices) }];
      }
      return [problem];
    });

  return { layers: expanded, problems, restore };
}

function fileSpans(file: PatchFile): { side: ReviewSide; startLine: number; endLine: number }[] {
  return file.fileDiff.hunks.flatMap((hunk) =>
    SIDES.flatMap((side) => {
      // @pierre/diffs: additionLines/deletionLines count +/- lines; additionCount includes context.
      const changed = side === "additions" ? hunk.additionLines : hunk.deletionLines;
      const span = hunkSpan(hunk, side);
      return changed > 0 && span.end >= span.start
        ? [{ side, startLine: span.start, endLine: span.end }]
        : [];
    }),
  );
}

const RANGE_PATH = /^(?<layer>layers\[\d+\](?:\.children\[\d+\])*)\.ranges\[(?<index>\d+)\]/u;

function restorePath(path: string, indices: ReadonlyMap<string, ExpandedIndex>): string {
  const match = RANGE_PATH.exec(path);
  const layer = match?.groups?.["layer"];
  const index = match?.groups?.["index"];
  if (match === null || layer === undefined || index === undefined) {
    return path;
  }
  const ordinal = [...layer.matchAll(/\[(\d+)\]/gu)]
    .map((step) => String(Number(step[1]) + 1))
    .join(".");
  const entry = indices.get(ordinal)?.[Number(index)];
  if (entry === undefined) {
    return path;
  }
  return `${layer}.ranges[${entry.authored - 1}]${path.slice(match[0].length)}`;
}

function isWholeFileRange(
  value: unknown,
): value is Readonly<Record<string, unknown>> & { readonly file: string } {
  return (
    isRecord(value) &&
    typeof value["file"] === "string" &&
    LINE_KEYS.every((key) => !Object.hasOwn(value, key))
  );
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
