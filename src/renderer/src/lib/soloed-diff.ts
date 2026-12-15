import type { ReviewLayer } from "../../../shared/review";
import { coverageSummary, effectiveLayers, type CoverageSummary } from "./coverage";
import type { PatchFile } from "../../../shared/diff/patch";
import { findLayer, soloFiles } from "../../../shared/layers";

export type SoloedDiff = {
  layers: ReviewLayer[];
  activeLayer: ReviewLayer | null;
  files: PatchFile[];
};

export const NO_FILES: readonly PatchFile[] = [];

type Derived = {
  summary: CoverageSummary;
  layers: ReviewLayer[];
  solos: Map<string | null, SoloedDiff>;
};

const cache = new WeakMap<readonly PatchFile[], WeakMap<readonly ReviewLayer[], Derived>>();

function derived(files: readonly PatchFile[], layers: readonly ReviewLayer[]): Derived {
  let byLayers = cache.get(files);
  if (byLayers === undefined) {
    byLayers = new WeakMap();
    cache.set(files, byLayers);
  }
  const hit = byLayers.get(layers);
  if (hit !== undefined) {
    return hit;
  }
  const summary = coverageSummary(files, layers);
  const entry: Derived = {
    summary,
    layers: effectiveLayers(files, layers, summary),
    solos: new Map(),
  };
  byLayers.set(layers, entry);
  return entry;
}

export function coverageFor(
  files: readonly PatchFile[],
  layers: readonly ReviewLayer[],
): CoverageSummary {
  return derived(files, layers).summary;
}

export function soloedDiff(
  files: readonly PatchFile[],
  layers: readonly ReviewLayer[],
  activeLayerId: string | null,
): SoloedDiff {
  const entry = derived(files, layers);
  const hit = entry.solos.get(activeLayerId);
  if (hit !== undefined) {
    return hit;
  }
  const activeLayer = findLayer(entry.layers, activeLayerId);
  const solo: SoloedDiff = {
    layers: entry.layers,
    activeLayer,
    files: soloFiles(files, activeLayer, entry.layers),
  };
  entry.solos.set(activeLayerId, solo);
  return solo;
}
