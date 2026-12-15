import { rangeItemSpelling, readRangeItem } from "../src/shared/markdown";
import { rangesYaml, yamlLines } from "../src/shared/review-files/front-matter";
import { LAYERS_DIR } from "../src/shared/review-files/names";
import type { FileLocations } from "../src/shared/review-files/reading";
import { markdownFile } from "../src/shared/review-files/text";
import type { FileUniverse } from "../src/tools/review-coverage";

export const UNSORTED_PREFIX = 999;
export const UNSORTED_STEM = `${UNSORTED_PREFIX}-unsorted`;
export const UNSORTED_LAYER = `${LAYERS_DIR}/${UNSORTED_STEM}.md`;
const UNSORTED_LABEL = "Unsorted";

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

export function unsortedItems(universe: readonly FileUniverse[]): {
  files: number;
  ranges: string[];
} {
  const ranges: string[] = [];
  let files = 0;
  for (const entry of universe) {
    if (!entry.coverable) {
      continue;
    }
    files += 1;
    const whole = readRangeItem(entry.file);
    if (whole !== null && whole.file === entry.file && whole.span === null && whole.note === null) {
      ranges.push(entry.file);
      continue;
    }
    for (const span of entry.spans) {
      ranges.push(rangeItemSpelling({ file: entry.file, ...span }));
    }
  }
  return { files, ranges };
}

export function unsortedLayer(ranges: readonly string[]): string {
  return markdownFile(yamlLines([["label", UNSORTED_LABEL]]) + rangesYaml(ranges), undefined);
}
