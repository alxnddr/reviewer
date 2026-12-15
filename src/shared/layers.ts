import type { SelectedLineRange } from "@pierre/diffs";
import type { ReviewAnchor, ReviewLayer } from "./review";
import { clamp } from "./clamp";
import { resolveAnchor } from "./diff/anchor";
import type { PatchFile } from "./diff/patch";

export const MAX_LAYER_DEPTH = 5;

export type LayerOutlineEntry = {
  layer: ReviewLayer;
  depth: number;
  ordinal: string;
  parent: ReviewLayer | null;
  ancestors: ReviewLayer[];
  children: ReviewLayer[];
  subtree: ReviewLayer[];
};

type LayerTree = {
  byId: Map<string, ReviewLayer>;
  parentOf: Map<string, ReviewLayer>;
  childrenOf: Map<string, ReviewLayer[]>;
  roots: ReviewLayer[];
  depthOf: Map<string, number>;
};

function ancestorChain(
  layer: ReviewLayer,
  byId: ReadonlyMap<string, ReviewLayer>,
): ReviewLayer[] | null {
  const chain: ReviewLayer[] = [];
  const seen = new Set<string>([layer.id]);
  let parentId = layer.parent;
  while (parentId !== undefined) {
    if (seen.has(parentId)) {
      return null;
    }
    const parent = byId.get(parentId);
    if (parent === undefined) {
      return null;
    }
    seen.add(parentId);
    chain.unshift(parent);
    if (chain.length >= MAX_LAYER_DEPTH) {
      return null;
    }
    parentId = parent.parent;
  }
  return chain;
}

function buildTree(layers: readonly ReviewLayer[]): LayerTree {
  const byId = new Map(layers.map((layer) => [layer.id, layer]));
  const parentOf = new Map<string, ReviewLayer>();
  const depthOf = new Map<string, number>();
  const childrenOf = new Map<string, ReviewLayer[]>();
  const roots: ReviewLayer[] = [];

  for (const layer of layers) {
    const chain = ancestorChain(layer, byId);
    const parent = chain === null ? undefined : chain.at(-1);
    depthOf.set(layer.id, chain === null ? 0 : chain.length);
    if (parent === undefined) {
      roots.push(layer);
      continue;
    }
    parentOf.set(layer.id, parent);
    const siblings = childrenOf.get(parent.id);
    if (siblings === undefined) {
      childrenOf.set(parent.id, [layer]);
    } else {
      siblings.push(layer);
    }
  }

  return { byId, parentOf, childrenOf, roots, depthOf };
}

const treeCache = new WeakMap<readonly ReviewLayer[], LayerTree>();

function getTree(layers: readonly ReviewLayer[]): LayerTree {
  const cached = treeCache.get(layers);
  if (cached !== undefined) {
    return cached;
  }
  const tree = buildTree(layers);
  treeCache.set(layers, tree);
  return tree;
}

export function layerOutline(layers: readonly ReviewLayer[]): LayerOutlineEntry[] {
  const tree = getTree(layers);

  const ordinals = new Map<string, string>();
  const number = (siblings: readonly ReviewLayer[], prefix: string): void => {
    for (const [index, layer] of siblings.entries()) {
      const ordinal = prefix === "" ? String(index + 1) : `${prefix}.${index + 1}`;
      ordinals.set(layer.id, ordinal);
      number(tree.childrenOf.get(layer.id) ?? [], ordinal);
    }
  };
  number(tree.roots, "");

  const subtrees = new Map<string, ReviewLayer[]>();
  const subtreeOf = (layer: ReviewLayer): ReviewLayer[] => {
    const cached = subtrees.get(layer.id);
    if (cached !== undefined) {
      return cached;
    }
    const collected = [layer];
    for (const child of tree.childrenOf.get(layer.id) ?? []) {
      collected.push(...subtreeOf(child));
    }
    subtrees.set(layer.id, collected);
    return collected;
  };

  const ancestorsOf = (layer: ReviewLayer): ReviewLayer[] => {
    const chain: ReviewLayer[] = [];
    let current = tree.parentOf.get(layer.id);
    while (current !== undefined) {
      chain.unshift(current);
      current = tree.parentOf.get(current.id);
    }
    return chain;
  };

  return layers.map((layer) => ({
    layer,
    depth: tree.depthOf.get(layer.id) ?? 0,
    ordinal: ordinals.get(layer.id) ?? "",
    parent: tree.parentOf.get(layer.id) ?? null,
    ancestors: ancestorsOf(layer),
    children: tree.childrenOf.get(layer.id) ?? [],
    subtree: subtreeOf(layer),
  }));
}

function layerSubtree(layer: ReviewLayer, layers: readonly ReviewLayer[]): ReviewLayer[] {
  const tree = getTree(layers);
  const collect = (current: ReviewLayer): ReviewLayer[] => [
    current,
    ...(tree.childrenOf.get(current.id) ?? []).flatMap((child) => collect(child)),
  ];
  return tree.byId.has(layer.id) ? collect(layer) : [layer];
}

export function layerRanges(layer: ReviewLayer, layers: readonly ReviewLayer[]): ReviewAnchor[] {
  return layerSubtree(layer, layers).flatMap((current) => current.ranges);
}

export function layerFilePaths(layer: ReviewLayer, layers: readonly ReviewLayer[]): string[] {
  const seen = new Set<string>();
  const paths: string[] = [];
  for (const range of layerRanges(layer, layers)) {
    if (!seen.has(range.file)) {
      seen.add(range.file);
      paths.push(range.file);
    }
  }
  return paths;
}

type AnchorLike = {
  file: string;
  side: ReviewAnchor["side"];
  startLine: number;
  endLine: number;
};

function rangeCovers(range: ReviewAnchor, anchor: AnchorLike): boolean {
  return (
    range.file === anchor.file &&
    range.side === anchor.side &&
    range.startLine <= anchor.endLine &&
    anchor.startLine <= range.endLine
  );
}

function layerOwnsAnchor(layer: ReviewLayer, anchor: AnchorLike): boolean {
  return layer.ranges.some((range) => rangeCovers(range, anchor));
}

export function layerOwning(
  layers: readonly ReviewLayer[],
  anchor: AnchorLike,
): ReviewLayer | null {
  const outline = layerOutline(layers);
  let best: LayerOutlineEntry | null = null;
  for (const entry of outline) {
    if (!layerOwnsAnchor(entry.layer, anchor)) {
      continue;
    }
    if (best === null || entry.depth > best.depth) {
      best = entry;
    }
  }
  return best?.layer ?? null;
}

export function firstLayerCovering(
  layers: readonly ReviewLayer[],
  anchor: AnchorLike,
): ReviewLayer | null {
  return layerOutline(layers).find((entry) => layerOwnsAnchor(entry.layer, anchor))?.layer ?? null;
}

export function findLayer(
  layers: readonly ReviewLayer[],
  activeId: string | null,
): ReviewLayer | null {
  if (activeId === null) {
    return null;
  }
  return layers.find((layer) => layer.id === activeId) ?? null;
}

export function stepLayer(
  layers: readonly ReviewLayer[],
  activeId: string | null,
  direction: 1 | -1,
): string | null {
  if (layers.length === 0) {
    return null;
  }
  const index = activeId === null ? -1 : layers.findIndex((layer) => layer.id === activeId);
  if (index === -1) {
    return (direction === 1 ? layers[0] : layers.at(-1))?.id ?? null;
  }
  const next = clamp(index + direction, 0, layers.length - 1);
  return layers[next]?.id ?? null;
}

export function soloFiles(
  files: readonly PatchFile[],
  layer: ReviewLayer | null,
  layers: readonly ReviewLayer[],
): PatchFile[] {
  if (layer === null) {
    return [...files];
  }
  const wanted = new Set(layerFilePaths(layer, layers));
  return files.filter((file) => wanted.has(file.path));
}

export type EmptySoloReason = "drifted" | "empty";

export function emptySoloReason(
  layer: ReviewLayer,
  layers: readonly ReviewLayer[],
): EmptySoloReason {
  return layerFilePaths(layer, layers).length === 0 ? "empty" : "drifted";
}

export type LayerScroll =
  | { kind: "placed"; fileId: string; range: SelectedLineRange }
  | { kind: "outdated" }
  | { kind: "none" };

export function capturesScroll(activeLayerId: string | null): boolean {
  return activeLayerId === null;
}

export function resolveLayerScroll(
  layer: ReviewLayer,
  layers: readonly ReviewLayer[],
  files: readonly PatchFile[],
  frozen: boolean,
): LayerScroll {
  const first = layerRanges(layer, layers)[0];
  if (first === undefined) {
    return { kind: "none" };
  }
  const file = files.find((candidate) => candidate.path === first.file) ?? null;
  const resolution =
    frozen && file !== null
      ? resolveAnchor(first, { kind: "frozen" })
      : resolveAnchor(first, { kind: "derived", file: file?.fileDiff ?? null });
  if (resolution.status === "outdated") {
    return { kind: "outdated" };
  }
  return {
    kind: "placed",
    fileId: first.file,
    range: { start: first.startLine, end: first.endLine, side: first.side },
  };
}
