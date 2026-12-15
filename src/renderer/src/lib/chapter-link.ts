import { chapterMatches } from "../../../shared/document-components";
import { layerOutline } from "../../../shared/layers";
import type { ReviewLayer } from "../../../shared/review";

export type ChapterLinks = {
  layers: readonly ReviewLayer[];
  onOpen: (layerId: string) => void;
};

export function chapterTarget(
  layers: readonly ReviewLayer[],
  label: string,
): { layer: ReviewLayer; ordinal: string } | null {
  const matches = chapterMatches(layers, label);
  const [layer] = matches;
  if (matches.length !== 1 || layer === undefined) {
    return null;
  }
  const entry = layerOutline(layers).find((candidate) => candidate.layer.id === layer.id);
  return entry === undefined ? null : { layer, ordinal: entry.ordinal };
}
