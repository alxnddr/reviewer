import { detectMovedBlocks, type MovedBlock } from "../../../../shared/diff/moved";
import type { PatchFile } from "../../../../shared/diff/patch";

const cache = new WeakMap<readonly PatchFile[], MovedBlock[]>();

export function movedBlocksFor(files: readonly PatchFile[]): MovedBlock[] {
  const hit = cache.get(files);
  if (hit !== undefined) {
    return hit;
  }
  const blocks = detectMovedBlocks(files);
  cache.set(files, blocks);
  return blocks;
}

export const NO_MOVED_BLOCKS: readonly MovedBlock[] = [];
