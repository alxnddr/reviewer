import type { ReactElement } from "react";
import { Compass } from "lucide-react";
import { RAIL_GLYPH, RailSection } from "@/components/rail";
import { ShortcutHint } from "@/components/ui/kbd";

// The tour doc's own row in the rail, above the layers.
//
// It used to be the first `treeitem` inside the layer tree, which put it one indent level
// deep in a widget whose every other row solos a layer — and it is not a layer. It carries
// no files, no ordinal, no read tally, nothing can be soloed to it, and selecting it goes
// through `openOverview` rather than `setActiveLayer`. The tree had to special-case it at
// every turn: its own id namespace, a branch in `select`, a row with half its fields nulled
// out, and a click handler that skipped the click-again-to-clear rule the real rows follow.
//
// Out here it is what it always was — a sibling of the Layers section, not a member of it —
// and the tree below it is uniformly layers. It is a `RailSection` like the bars above and
// below it, because that is the level it sits at: the rail reads Diff / Overview / Layers /
// Comments / files, top to bottom.
//
// A review need not have one. Absent, the rail simply starts at Layers.
//
// It carries its own bottom border, unconditionally — unlike the two sections below it,
// whose borders come and go with their disclosure (open, they fill a resize panel and the
// seam handle draws the line instead). This row is never a panel and never opens, so there
// is no state in which something else would draw it: without the border the row runs
// straight into the Layers bar and the two read as one two-line block.
//
// ── No mark ──────────────────────────────────────────────────────────────────────────────
// The row always opens the overview, and says nothing about *where* the document will open.
// For one commit it did: while the reader was on a *trip* away from the overview it trailed a
// ↩ and its hint read "Back to where you were", and that mark was the whole visible surface of
// the return. It was the wrong place for it — the reader who needs the way back has just
// clicked something in the page and is looking at the page, not at a glyph in the rail, and
// with the sidebar hidden there was nothing at all. A pill floating over the diff replaced it,
// and history replaced the pill: the way back is now the title bar's ‹ and ⌘[
// (`HistoryButtons.tsx`), which return to the exact place from anywhere. This row is the plain
// door — an ordinary navigation, a step like any other, landing on the hub's place
// (`planDocReturn`) — and it does not advertise a return, so there is one surface for that and
// not two.

type OverviewRowProps = {
  /** Whether the doc is the reader's current stop — the store clears the soloed layer when
   * it opens, so this and a selected layer row are mutually exclusive by construction. */
  selected: boolean;
  onOpen: () => void;
};

export function OverviewRow({ selected, onOpen }: OverviewRowProps): ReactElement {
  return (
    <RailSection
      // The doc discloses nothing — there is one of it and it is either your stop or it
      // isn't — so it passes null and `RailSection` holds the twisty's slot empty. A row
      // that skipped the slot would hang its glyph and its label a step left of every
      // other section in the rail.
      expanded={null}
      selected={selected}
      bordered={true}
      onSelect={onOpen}
      aria-current={selected ? "page" : undefined}
      // The same glyph the chapter band uses for the door back here, so the stop and the
      // way to it are recognisably one thing.
      icon={<Compass aria-hidden="true" className={RAIL_GLYPH} />}
      tooltip={<ShortcutHint id="overview.toggle" />}
    >
      Overview
    </RailSection>
  );
}
