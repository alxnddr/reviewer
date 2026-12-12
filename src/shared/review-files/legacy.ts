import { layerOutline, type LayerOutlineEntry } from "../layers";
import {
  flattenLayers,
  walkLayerInputs,
  type ReviewArtifact,
  type ReviewLayerInput,
} from "../review";
import type { ReviewFiles } from "./names";
import { filesOfArtifact } from "./write";

// A `.reviewer.json` artifact, as `parseArtifactTolerantly` read it, → the files of its folder,
// drawn as the app draws that artifact today. The one difference from `filesOfArtifact` is depth.
// The app opens a JSON artifact nested past `MAX_LAYER_DEPTH` and shows each layer past the cap
// un-nested, at the top of the outline (`layers.ts`'s `ancestorChain`). A folder refuses that
// depth instead (`tooDeep`), because depth read from file names is what bounds the recursion over
// an untrusted folder, and relaxing it for one reader would undo that. So the layers are re-nested
// along the parent links the outline honours before they are written, and a legacy file that opens
// today still opens, with the same section numbers and depths.
//
// The un-nesting is the outline's own, not a second copy of it: the tree is flattened exactly as
// `importReview` flattens it and read back through `layerOutline`. A layer row can move, and only
// one kind can: a layer the cap un-nests, followed in the JSON by a sibling of an ancestor, is
// drawn today between that ancestor's rows at depth 0; as a top-level layer it now follows them.
// Its number, its depth and its parent are the same.

export function filesOfLegacyArtifact(artifact: ReviewArtifact): ReviewFiles {
  return filesOfArtifact({ ...artifact, layers: layersAsOutlined(artifact.layers) });
}

/** The authored layers, each nested under the parent the outline gives it. */
function layersAsOutlined(inputs: readonly ReviewLayerInput[]): ReviewLayerInput[] {
  let stamped = 0;
  const flat = flattenLayers(inputs, { newId: () => String((stamped += 1)) });
  // Both walks are the same pre-order over `children`, so row i of one is row i of the other.
  const authored = new Map(
    walkLayerInputs(inputs).map((entry, row) => [flat[row]?.id, entry.layer] as const),
  );
  const outline = layerOutline(flat);
  const entries = new Map(outline.map((entry) => [entry.layer.id, entry]));
  // Bounded by the cap: the outline honours no chain deeper than `MAX_LAYER_DEPTH`. Every id it
  // names was stamped above and is in its own rows, so a miss is a broken invariant, and it throws
  // rather than drop a layer from the converted review without a word.
  const nest = (entry: LayerOutlineEntry): ReviewLayerInput => {
    const input = authored.get(entry.layer.id);
    if (input === undefined) {
      throw new Error(`layer outline names a layer the walk did not stamp: ${entry.layer.id}`);
    }
    const children = entry.children.map((child) => {
      const childEntry = entries.get(child.id);
      if (childEntry === undefined) {
        throw new Error(`layer outline names a child it has no row for: ${child.id}`);
      }
      return nest(childEntry);
    });
    return { ...input, children };
  };
  return outline.filter((entry) => entry.parent === null).map((entry) => nest(entry));
}
