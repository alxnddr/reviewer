import type { ReviewSide } from "../shared/review";
import type { PatchFile } from "../shared/diff/patch";
import { hunkSpan } from "../shared/diff/walk";
import type { ValidationProblem } from "./review-validator";

// Whole-file range sugar: in a *draft* — what `rvw emit` reads, never an artifact — a layer
// range may be just `{ "file": path }` (with a `note` if it wants one), meaning "every changed
// line of this file, on both sides". Agents writing real reviews kept hand-copying every hunk of
// a file out of `rvw diff --json` into one range per hunk per side, for the common chapter that
// is simply "this file": tedious, and the place a transcribed number went wrong.
//
// **Compiled away, not persisted.** `rvw emit` expands each one into the per-hunk, per-changed-side
// ranges the diff has for that file *before* the gate runs, and writes the expanded form. The
// artifact schema is unchanged, so an older app opens what a newer `rvw` writes, and every
// reader of a range — placement, coverage, the overview's file rows, the app's scroll — keeps
// the one shape it has. The `guided-reviews` branch took the other road: a `WholeFileLayerRange`
// arm in the persisted schema, expanded at render from the diff as it stands. That is truer to
// "persist inputs, re-derive the rest" — a whole-file range would follow a force-pushed branch —
// but it made `ReviewLayerRange` a union every consumer had to narrow, and an artifact using it
// was one an older app refused. Expanding at emit buys the authoring ease at none of that cost;
// what it gives up is only that the written ranges are the file's hunks *at emit*, which is what
// every hand-written range already is.
//
// An expanded range is a hunk's extent on one side (`hunkSpan`, context included) — the span
// `rvw diff --json` lists as `hunks` and the gate accepts an anchor anywhere inside, so every
// expanded range places by construction and covers every changed line the hunk has on that
// side. A side is written only when the hunk *changes* a line there (its `+`/`-` count, not
// `hunkSpan`'s extent): a hunk that only inserts still has context rows on the old side, and a
// range over those would be context alone — twice the ranges, the layer's marks spread onto
// unchanged old-side rows, and the authored note landing on the range that says nothing. In
// file order, each hunk's deletions before its additions, the order a unified diff reads. The authored range's own keys (its `note`) ride on the first expanded range only: on
// the overview's file row the first note wins, so one copy says it and more would be noise.
//
// What cannot be expanded is a problem located the way a range's is — layer ordinal and the
// 1-based position the author wrote — never a silent drop: a file not in the diff (named under
// its new path if it was renamed), or one that is but has no lines (a binary, a pure rename).
// Such a range is stood in for by a **placeholder** — a one-line range on that file, which
// cannot place — so the rest of the gate runs on an outline of the same shape: a layer whose
// only range was the bad one does not *also* report that it walks no code. The placeholder's
// own refusal is then removed (`restore`), and every range position the gate reports is mapped
// back from the expanded array to the authored one, so a problem on the range written after a
// whole-file range names the range the author wrote, not its index after expansion.
//
// Detection is by shape, on untrusted JSON: an object whose `file` is a string and which has
// none of `side`, `startLine`, `endLine`. A range carrying *some* of them is a half-written
// line range, and is left alone for the schema to name the missing field.

/** A layer's ranges as the gate sees them, one entry per *expanded* range: the 1-based position
 * the author wrote it at, and whether it is a placeholder for a range that did not expand. */
type ExpandedIndex = readonly { readonly authored: number; readonly placeholder: boolean }[];

export type WholeFileExpansion = {
  /** The draft's `layers` with every whole-file range expanded — untrusted still, for the
   * schema to check; anything not shaped like an outline is passed through untouched. */
  readonly layers: unknown;
  /** One `wholeFileRange` problem per range that could not be expanded. */
  readonly problems: readonly ValidationProblem[];
  /** The gate's problems about the expanded draft, back in the author's coordinates (see the
   * header): range positions mapped back, placeholder refusals removed. */
  readonly restore: (problems: readonly ValidationProblem[]) => ValidationProblem[];
};

const SIDES: readonly ReviewSide[] = ["deletions", "additions"];
const LINE_KEYS = ["side", "startLine", "endLine"] as const;

/** Expand every whole-file range in a draft's `layers` against the diff's parsed files. With no
 * files at all there is no diff to expand against and nothing is reported here — the gate's
 * own `missingPatch` says so, once. Pure. */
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

/** Each hunk's extent on each side it *changes* a line on (see the header: a side holding only
 * context is skipped), in file order, deletions before additions within a hunk. Empty for a file
 * with no hunks (a binary, a pure rename, a mode change). */
function fileSpans(file: PatchFile): { side: ReviewSide; startLine: number; endLine: number }[] {
  return file.fileDiff.hunks.flatMap((hunk) =>
    SIDES.flatMap((side) => {
      // @pierre/diffs' counts of `+` and `-` lines only — `additionCount`/`deletionCount` are
      // the header's, context included.
      const changed = side === "additions" ? hunk.additionLines : hunk.deletionLines;
      const span = hunkSpan(hunk, side);
      return changed > 0 && span.end >= span.start
        ? [{ side, startLine: span.start, endLine: span.end }]
        : [];
    }),
  );
}

/** A schema problem's path inside an expanded layer's `ranges`, back at the authored position:
 * `layers[0].children[1].ranges[4].note` → `…ranges[2].note` when expanded index 4 came from
 * the third range the author wrote. */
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

/** `{ "file": path }`, optionally with other keys, and none of a line range's. */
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
