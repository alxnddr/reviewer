import type { Comment, ReviewLayer } from "../../../shared/review";
import { countLabel } from "../../../shared/plural";
import { changedLines, type ChangedLines } from "../../../tools/review-coverage";
import { effectiveLayers } from "./coverage";
import type { FileChangeStatus, PatchFile } from "../../../shared/diff/patch";
import { snippetForAnchor, type DiffSnippet } from "../../../shared/diff/snippet";
import { layerOutline, layerOwning, resolveLayerScroll } from "../../../shared/layers";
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

export type OverviewInput = {
  layers: readonly ReviewLayer[];
  files: readonly PatchFile[];
  comments: readonly Comment[];
  frozen: boolean;
  readFiles: ReadFiles;
};

function coveredIn(
  changed: ChangedLines,
  ranges: readonly {
    side: "additions" | "deletions";
    startLine: number;
    endLine: number;
  }[],
): { additions: number; deletions: number } {
  let additions = 0;
  let deletions = 0;
  for (const side of ["additions", "deletions"] as const) {
    for (const line of changed[side]) {
      const covered = ranges.some(
        (range) => range.side === side && range.startLine <= line && line <= range.endLine,
      );
      if (!covered) {
        continue;
      }
      if (side === "additions") {
        additions += 1;
      } else {
        deletions += 1;
      }
    }
  }
  return { additions, deletions };
}

function firstSnippet(
  ranges: readonly {
    file: string;
    side: "additions" | "deletions";
    startLine: number;
    endLine: number;
  }[],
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

export function buildOverview({
  layers,
  files,
  comments,
  frozen,
  readFiles,
}: OverviewInput): OverviewModel {
  const byPath = new Map(files.map((file) => [file.path, file]));
  const read = readPaths(files, readFiles);
  const changedByPath = new Map(files.map((file) => [file.path, changedLines(file)]));

  const effective = layers.length === 0 ? [] : effectiveLayers(files, layers);

  const ownerOf = new Map<string, string>();
  for (const comment of comments) {
    const owner = layerOwning(effective, comment);
    if (owner !== null) {
      ownerOf.set(comment.id, owner.id);
    }
  }

  const outline = new Map(layerOutline(layers).map((entry) => [entry.layer.id, entry]));
  const chapters = effective.map((layer): OverviewChapter => {
    const entry = outline.get(layer.id);
    const subtree = entry?.subtree ?? [layer];
    const ranges = subtree.flatMap((current) => current.ranges);
    const paths = new Set(ranges.map((range) => range.file));
    const rangesByPath = new Map<string, typeof ranges>();
    for (const range of ranges) {
      const forFile = rangesByPath.get(range.file);
      if (forFile === undefined) {
        rangesByPath.set(range.file, [range]);
      } else {
        forFile.push(range);
      }
    }
    let additions = 0;
    let deletions = 0;
    const entries: OverviewFileEntry[] = [];
    for (const path of paths) {
      const changed = changedByPath.get(path);
      const forFile = rangesByPath.get(path) ?? [];
      const counts =
        changed === undefined ? { additions: 0, deletions: 0 } : coveredIn(changed, forFile);
      additions += counts.additions;
      deletions += counts.deletions;
      entries.push({
        path,
        status: byPath.get(path)?.status ?? null,
        additions: counts.additions,
        deletions: counts.deletions,
        read: read.has(path),
        note: forFile.find((range) => range.note !== undefined)?.note ?? null,
      });
    }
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
      snippet: firstSnippet(ranges, byPath),
    };
  });

  let additions = 0;
  let deletions = 0;
  for (const changed of changedByPath.values()) {
    additions += changed.additions.size;
    deletions += changed.deletions.size;
  }

  return {
    chapters,
    files: files.length,
    additions,
    deletions,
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
