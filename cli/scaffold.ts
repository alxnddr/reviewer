import { LAYERS_DIR } from "../src/shared/review-files/names";
import type { FileLocations } from "../src/shared/review-files/reading";

export const UNSORTED_PREFIX = 999;
export const UNSORTED_STEM = `${UNSORTED_PREFIX}-unsorted`;
export const UNSORTED_LAYER = `${LAYERS_DIR}/${UNSORTED_STEM}.md`;
export const UNSORTED_LABEL = "Unsorted";

export function chaptersOf<T extends { readonly label: string }>(
  layers: readonly T[],
  locations: FileLocations,
): T[] {
  return layers.filter(
    (layer, index) =>
      !(
        layer.label === UNSORTED_LABEL &&
        locations.get(`layers[${index}].label`)?.file === UNSORTED_LAYER
      ),
  );
}
