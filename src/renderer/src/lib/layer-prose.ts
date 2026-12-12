import type { ProseTier } from "../../../shared/markdown";
import type { ReviewLayer } from "../../../shared/review";

// What the layer band (`components/LayerIntro.tsx`) shows under its heading, and in which
// prose tier. A pure function so the tier choice is held by a test rather than by a prop
// literal in a component nobody renders in a test.
//
// The band falls back to the layer's one-line `summary` when it carries no `description` —
// the inferred not-covered layer is exactly that shape (`coverage.ts`). The fallback keeps
// the **comment** tier: the gate parses and tag-checks the overview body and the layer
// descriptions and nothing else (`tools/review-validator.ts`), so a summary drawn as a
// document would chip a `<kbd>` rvw had let through — breaking the promise that a tag the
// app refuses is one the gate refused. Gating the summary as a document too was the other
// way to close the gap and was not taken: a one-line deck has no room for a block tag, and
// `rvw components` names the two fields that take tags.

/** The band's prose and the tier it is read in, or null for a bare label (no description,
 * no summary), whose band is its heading bar alone. */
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
