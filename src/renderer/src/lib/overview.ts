import type { Comment, ReviewLayer, ReviewLayerRange, ReviewSide } from "../../../shared/review";
import { countLabel } from "../../../shared/plural";
import { changedLines, type ChangedLines } from "../../../tools/review-coverage";
import { effectiveLayers } from "./coverage";
import type { FileChangeStatus, PatchFile } from "../../../shared/diff/patch";
import { snippetForAnchor, type DiffSnippet } from "../../../shared/diff/snippet";
import {
  layerOutline,
  layerOwning,
  resolveLayerScroll,
  type LayerOutlineEntry,
} from "../../../shared/layers";
import {
  layerTally,
  nextUnreadLayer,
  readPaths,
  tallyRead,
  type ReadFiles,
  type ReadTally,
} from "./read-progress";

const SNIPPET_LINES = 6;

export type OverviewFileEntry = {
  path: string;
  status: FileChangeStatus | null;
  additions: number;
  deletions: number;
  read: boolean;
  note: string | null;
};

export type OverviewChapter = {
  layer: ReviewLayer;
  depth: number;
  ordinal: string | null;
  hasChildren: boolean;
  files: OverviewFileEntry[];
  additions: number;
  deletions: number;
  comments: number;
  blocking: number;
  firstCommentId: string | null;
  read: ReadTally;
  outdated: boolean;
  skim: boolean;
  snippet: { file: string; snippet: DiffSnippet } | null;
};

export type OverviewModel = {
  chapters: OverviewChapter[];
  files: number;
  additions: number;
  deletions: number;
  comments: number;
  read: ReadTally;
  resumeLayerId: string | null;
};

type OverviewInput = {
  layers: readonly ReviewLayer[];
  files: readonly PatchFile[];
  comments: readonly Comment[];
  frozen: boolean;
  readFiles: ReadFiles;
};

type LineCounts = { additions: number; deletions: number };

function coveredIn(changed: ChangedLines, ranges: readonly ReviewLayerRange[]): LineCounts {
  const count = (side: ReviewSide): number =>
    [...changed[side]].filter((line) =>
      ranges.some(
        (range) => range.side === side && range.startLine <= line && line <= range.endLine,
      ),
    ).length;
  return { additions: count("additions"), deletions: count("deletions") };
}

function firstSnippet(
  ranges: readonly ReviewLayerRange[],
  byPath: ReadonlyMap<string, PatchFile>,
): { file: string; snippet: DiffSnippet } | null {
  for (const range of ranges) {
    const file = byPath.get(range.file);
    if (file === undefined) {
      continue;
    }
    const snippet = snippetForAnchor(file.fileDiff, range, SNIPPET_LINES);
    if (snippet !== null) {
      return { file: range.file, snippet };
    }
  }
  return null;
}

type OverviewContext = OverviewInput & {
  byPath: ReadonlyMap<string, PatchFile>;
  read: ReadonlySet<string>;
  changedByPath: ReadonlyMap<string, ChangedLines>;
  ownerOf: ReadonlyMap<string, string>;
  outline: ReadonlyMap<string, LayerOutlineEntry>;
};

type ChapterFiles = LineCounts & { entries: OverviewFileEntry[] };

function chapterFiles(ranges: readonly ReviewLayerRange[], context: OverviewContext): ChapterFiles {
  const rangesByPath = new Map<string, ReviewLayerRange[]>();
  for (const range of ranges) {
    rangesByPath.set(range.file, [...(rangesByPath.get(range.file) ?? []), range]);
  }
  const files: ChapterFiles = { entries: [], additions: 0, deletions: 0 };
  for (const [path, forFile] of rangesByPath) {
    const changed = context.changedByPath.get(path);
    const counts =
      changed === undefined ? { additions: 0, deletions: 0 } : coveredIn(changed, forFile);
    files.additions += counts.additions;
    files.deletions += counts.deletions;
    files.entries.push({
      path,
      status: context.byPath.get(path)?.status ?? null,
      ...counts,
      read: context.read.has(path),
      note: forFile.find((range) => range.note !== undefined)?.note ?? null,
    });
  }
  return files;
}

function chapterOf(layer: ReviewLayer, context: OverviewContext): OverviewChapter {
  const { comments, ownerOf, files, layers, readFiles, frozen } = context;
  const entry = context.outline.get(layer.id);
  const subtree = entry?.subtree ?? [layer];
  const ranges = subtree.flatMap((current) => current.ranges);
  const { entries, additions, deletions } = chapterFiles(ranges, context);
  const within = new Set(subtree.map((current) => current.id));
  const held = comments.filter((comment) => {
    const owner = ownerOf.get(comment.id);
    return owner !== undefined && within.has(owner);
  });
  return {
    layer,
    depth: entry?.depth ?? 0,
    ordinal: entry?.ordinal ?? null,
    hasChildren: (entry?.children.length ?? 0) > 0,
    files: entries,
    additions,
    deletions,
    comments: held.length,
    blocking: held.filter((comment) => comment.severity === "blocking").length,
    firstCommentId: held[0]?.id ?? null,
    read: layerTally(files, layer, layers, readFiles),
    outdated: resolveLayerScroll(layer, layers, files, frozen).kind === "outdated",
    skim: layer.skim === true || (entry?.ancestors ?? []).some((a) => a.skim === true),
    snippet: firstSnippet(ranges, context.byPath),
  };
}

export function buildOverview(input: OverviewInput): OverviewModel {
  const { layers, files, comments, readFiles } = input;
  const changedByPath = new Map(files.map((file) => [file.path, changedLines(file)]));
  const effective = layers.length === 0 ? [] : effectiveLayers(files, layers);
  const ownerOf = new Map<string, string>();
  for (const comment of comments) {
    const owner = layerOwning(effective, comment);
    if (owner !== null) {
      ownerOf.set(comment.id, owner.id);
    }
  }
  const context: OverviewContext = {
    ...input,
    byPath: new Map(files.map((file) => [file.path, file])),
    read: readPaths(files, readFiles),
    changedByPath,
    ownerOf,
    outline: new Map(layerOutline(layers).map((entry) => [entry.layer.id, entry])),
  };
  const changed = [...changedByPath.values()];
  return {
    chapters: effective.map((layer) => chapterOf(layer, context)),
    files: files.length,
    additions: changed.reduce((sum, lines) => sum + lines.additions.size, 0),
    deletions: changed.reduce((sum, lines) => sum + lines.deletions.size, 0),
    comments: comments.length,
    read: tallyRead(files, readFiles),
    resumeLayerId: nextUnreadLayer(files, effective, readFiles),
  };
}

export function chapterCommentLabel(comments: number, blocking: number): string {
  if (blocking === 0) {
    return countLabel(comments, "comment");
  }
  const others = comments - blocking;
  return others <= 0
    ? `${blocking} blocking`
    : `${blocking} blocking, ${countLabel(others, "other")}`;
}
