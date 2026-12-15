import type { PatchFile } from "../../../shared/diff/patch";
import { clamp } from "../../../shared/clamp";
import { resolveLayerScroll, type LayerOutlineEntry } from "../../../shared/layers";
import type { ReviewLayer } from "../../../shared/review";
import { layerTally, type ReadTally, type ReadFiles } from "@/lib/read-progress";

export type LayerRow = {
  id: string;
  kind: "layer" | "uncovered";
  depth: number;
  ordinal: string | null;
  label: string;
  summary: string | null;
  expandable: boolean;
  hidden: boolean;
  outdated: boolean;
  related: boolean;
  read: ReadTally;
};

type LayerRowsInput = {
  outline: readonly LayerOutlineEntry[];
  collapsed: ReadonlySet<string>;
  outdatedIds: ReadonlySet<string>;
  uncovered: ReviewLayer | null;
  activeLayerId: string | null;
  tallies: ReadonlyMap<string, ReadTally>;
};

type TalliesInput = {
  files: readonly PatchFile[];
  layers: readonly ReviewLayer[];
  uncovered: ReviewLayer | null;
  readFiles: ReadFiles;
};

const NO_TALLY: ReadTally = { read: 0, total: 0 };

export function outdatedLayerIds(
  layers: readonly ReviewLayer[],
  files: readonly PatchFile[],
  frozen: boolean,
): Set<string> {
  const ids = new Set<string>();
  for (const layer of layers) {
    if (resolveLayerScroll(layer, layers, files, frozen).kind === "outdated") {
      ids.add(layer.id);
    }
  }
  return ids;
}

export function layerTallies({
  files,
  layers,
  uncovered,
  readFiles,
}: TalliesInput): Map<string, ReadTally> {
  const byId = new Map<string, ReadTally>();
  for (const layer of layers) {
    byId.set(layer.id, layerTally(files, layer, layers, readFiles));
  }
  if (uncovered !== null) {
    byId.set(uncovered.id, layerTally(files, uncovered, layers, readFiles));
  }
  return byId;
}

export function buildLayerRows({
  outline,
  collapsed,
  outdatedIds,
  uncovered,
  activeLayerId,
  tallies,
}: LayerRowsInput): LayerRow[] {
  const active = outline.find((entry) => entry.layer.id === activeLayerId);
  const related = new Set([
    ...(active?.subtree ?? []).map((layer) => layer.id),
    ...(active?.ancestors ?? []).map((layer) => layer.id),
  ]);
  const hiddenIds = new Set<string>();
  const layerRows = outline.map((entry): LayerRow => {
    const hidden = entry.ancestors.some((ancestor) => hiddenIds.has(ancestor.id));
    if (hidden || collapsed.has(entry.layer.id)) {
      hiddenIds.add(entry.layer.id);
    }
    return {
      id: entry.layer.id,
      kind: "layer",
      depth: entry.depth,
      ordinal: entry.ordinal,
      label: entry.layer.label,
      summary: entry.layer.summary ?? null,
      expandable: entry.children.length > 0,
      hidden,
      outdated: outdatedIds.has(entry.layer.id),
      related: related.has(entry.layer.id),
      read: tallies.get(entry.layer.id) ?? NO_TALLY,
    };
  });
  if (uncovered === null) {
    return layerRows;
  }
  return [
    ...layerRows,
    {
      id: uncovered.id,
      kind: "uncovered",
      depth: 0,
      ordinal: null,
      label: "Not covered",
      summary: uncovered.summary ?? null,
      expandable: false,
      hidden: false,
      outdated: false,
      related: false,
      read: tallies.get(uncovered.id) ?? NO_TALLY,
    },
  ];
}

export function steppedRow(
  visible: readonly LayerRow[],
  currentId: string | null,
  direction: 1 | -1,
): LayerRow | undefined {
  const index = visible.findIndex((row) => row.id === currentId);
  if (index !== -1) {
    return visible[clamp(index + direction, 0, visible.length - 1)];
  }
  return direction === 1 ? visible[0] : visible.at(-1);
}
