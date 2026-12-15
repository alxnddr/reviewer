import type { ProseTier } from "../../../shared/markdown";
import type { ReviewLayer } from "../../../shared/review";

export function layerBandProse(
  layer: Pick<ReviewLayer, "summary" | "description">,
): { text: string; tier: ProseTier } | null {
  if (layer.description !== undefined) {
    return { text: layer.description, tier: "document" };
  }
  if (layer.summary !== undefined) {
    return { text: layer.summary, tier: "comment" };
  }
  return null;
}
