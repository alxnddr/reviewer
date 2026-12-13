import { LAYERS_DIR } from "../src/shared/review-files/names";
import type { FileLocations } from "../src/shared/review-files/read";

// The layer `rvw init --layers files` writes: every changed file whole, under one layer labelled
// Unsorted, so a draft opens with every line in some chapter. It is a scaffold, not a chapter, and
// two rules keep it one:
//
//   - It stays last. Its prefix, 999, is the highest a three-digit name has, and `rvw add layer`
//     numbers a new layer after the last *chapter* rather than after it, so a chapter added later
//     sorts above it instead of landing at `1000-…` below it.
//   - It covers nothing. Its whole-file ranges cover every changed line, so counting it would read
//     100% from the first call and `rvw check --coverage` could never say what is still to place.
//     A draft's coverage is counted over its chapters alone, and `rvw add layer --rest` takes the
//     lines no chapter holds; what the scaffold still names is exactly what is left to sort.
//
// Told by its file and its label together, so a layer an author wrote at another name, or the
// scaffold relabelled into a real chapter, is a chapter.

/** The scaffold's number: the highest a three-digit name has, so a chapter numbered below it sorts
 * above it. */
export const UNSORTED_PREFIX = 999;
export const UNSORTED_STEM = `${UNSORTED_PREFIX}-unsorted`;
export const UNSORTED_LAYER = `${LAYERS_DIR}/${UNSORTED_STEM}.md`;
export const UNSORTED_LABEL = "Unsorted";

/** `layers` (a draft's top level, in order) without the scaffold. */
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
