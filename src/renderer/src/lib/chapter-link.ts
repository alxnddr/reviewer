import { chapterMatches } from "../../../shared/document-components";
import { layerOutline } from "../../../shared/layers";
import type { ReviewLayer } from "../../../shared/review";

// Where a `<Chapter label='…'>` goes: the one layer whose label it is, resolved by the catalog's
// own `chapterMatches` — the rule `rvw` refused anything but exactly one match by — and numbered
// as the rail numbers it (`layerOutline`), so the section number in the sentence is the one the
// reader finds beside the chapter in the rail.
//
// A label that names no layer, or two, is not guessed at: the gate refused it, so it reaches the
// app only from an artifact nobody gated, and a link to whichever of two chapters came first
// would be a link the author did not write. It reads as its words instead
// (`components/document/ChapterLink.tsx`).

/** What a surface that navigates hands its chapters' links: the session's layers, and the
 * store's own layer navigation (`setActiveLayer`), which leaves the document as one step in
 * history — Back returns to the line the link was clicked from — exactly as the rail's rows and
 * a section heading do. */
export type ChapterLinks = {
  layers: readonly ReviewLayer[];
  onOpen: (layerId: string) => void;
};

/** The chapter a label opens, with its section number — or null when it names no one layer. */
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
