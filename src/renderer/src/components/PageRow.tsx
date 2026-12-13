import type { ReactElement } from "react";
import { BookOpen, Gauge } from "lucide-react";
import { assertNever } from "../../../shared/assert";
import type { DocPage } from "@/lib/scroll";
import type { ShortcutId } from "@/lib/shortcuts";
import { RAIL_GLYPH, RailSection } from "@/components/rail";
import { ShortcutHint } from "@/components/ui/kbd";

// The rows of the review's two document pages in the rail, above the layers: Summary, the page a
// review opens on, then Guide, the author's prose with a section per chapter. One component for
// both, because they are one kind of thing — a page you stand on — and two components that drew
// it would come to differ in a glyph's inset or a border.
//
// They used to be one row, Overview, and before that the first `treeitem` inside the layer tree,
// which put the document one indent level deep in a widget whose every other row solos a layer
// — and it is not a layer. It carries no files, no ordinal, no read tally, nothing can be soloed
// to it, and selecting it goes through `openPage` rather than `setActiveLayer`. Out here the
// pages are what they always were — siblings of the Layers section, not members of it — and the
// tree below is uniformly layers. The rail reads Diff / Summary / Guide / Layers / Comments /
// files, top to bottom.
//
// A review need not have an overview, and both pages are drawn from it. Without one there are
// no rows, and the rail simply starts at Layers.
//
// The Guide's row carries the pair's bottom border, unconditionally — unlike the two sections
// below, whose borders come and go with their disclosure (open, they fill a resize panel and the
// seam handle draws the line instead). These rows are never a panel and never open, so there is
// no state in which something else would draw it: without the border the pair runs straight
// into the Layers bar and the three read as one block. The Summary's row has none, so the two
// pages read as one group.
//
// Nothing else is drawn on a row — no verdict chip, no count, no dot. The Summary page says all
// of that at full size one click away, and a rail row that restates it is a second place for it
// to go stale.
//
// ── No mark ──────────────────────────────────────────────────────────────────────────────
// A row always opens its page, and says nothing about *where* the page will open. For one
// commit the overview's did: while the reader was on a *trip* away from it, it trailed a ↩ and
// its hint read "Back to where you were", and that mark was the whole visible surface of the
// return. It was the wrong place for it — the reader who needs the way back has just clicked
// something in the page and is looking at the page, not at a glyph in the rail, and with the
// sidebar hidden there was nothing at all. A pill floating over the diff replaced it, and
// history replaced the pill: the way back is now the title bar's ‹ and ⌘[ (`HistoryButtons.tsx`),
// which return to the exact place from anywhere. These rows are plain doors — ordinary
// navigation, a step like any other, landing on the page's hub place (`planDocReturn`) — and they
// do not advertise a return, so there is one surface for that and not two.

type PageRowProps = {
  page: DocPage;
  /** Whether this page is the reader's current stop — the store clears the soloed layer when a
   * page opens, so this and a selected layer row are mutually exclusive by construction. */
  selected: boolean;
  onOpen: () => void;
};

type PageFace = { label: string; icon: ReactElement; shortcut: ShortcutId };

/** What each page's row shows: its name, its glyph, and the key that toggles it. A closed
 * switch, so a third page is a compile error here rather than a row with no name. */
function pageFace(page: DocPage): PageFace {
  switch (page) {
    case "summary":
      return {
        label: "Summary",
        icon: <Gauge aria-hidden="true" className={RAIL_GLYPH} />,
        shortcut: "summary.toggle",
      };
    case "guide":
      return {
        label: "Guide",
        icon: <BookOpen aria-hidden="true" className={RAIL_GLYPH} />,
        shortcut: "guide.toggle",
      };
    default:
      return assertNever(page);
  }
}

export function PageRow({ page, selected, onOpen }: PageRowProps): ReactElement {
  const face = pageFace(page);
  return (
    <RailSection
      // A page discloses nothing — there is one of it and it is either your stop or it isn't —
      // so it passes null and `RailSection` holds the twisty's slot empty. A row that skipped
      // the slot would hang its glyph and its label a step left of every other section in the
      // rail.
      expanded={null}
      selected={selected}
      bordered={page === "guide"}
      onSelect={onOpen}
      aria-current={selected ? "page" : undefined}
      icon={face.icon}
      tooltip={<ShortcutHint id={face.shortcut} />}
    >
      {face.label}
    </RailSection>
  );
}
