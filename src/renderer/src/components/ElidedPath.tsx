import type { ReactElement } from "react";
import { Elided } from "@/components/Elided";
import { splitPath } from "@/lib/split-path";
import { cn } from "@/lib/utils";

// A file's path and the line marker after it (`src/lib/diff/walk.ts:12-30`), drawn in whatever
// width its box is given. A code figure's caption (`document/FigureCaption.tsx`) and a moved
// block's "Moved to" chip (`diff/MovedBlockNote.tsx`) name a place this way.
//
// The order it gives things up in: first the directory, from the front (`…/diff/walk.ts:12-30`),
// then the name, from the end (`…/wa…:12-30`); the marker never. Cut from the right instead, two
// files of one deep directory, the usual pair in a `<Compare>`, read as the same stub twice, and
// the marker, the one coordinate a reader cannot recover from the screen, goes first. The split is
// `lib/split-path.ts`'s, the rail heading's. The name and the marker sit in a box that never shrinks
// below itself (`shrink-0`) but never grows past the path less the directory's least
// (`NAME_LEAVES`), so the directory shrinks alone until it is down to its ellipsis, and only then
// does the name take one too.
//
// Each cut part keeps room for its ellipsis (`KEEPS_ELLIPSIS`), so a cut part always says it was
// cut: a directory cut to nothing reads `…/walk.ts`, never `/walk.ts`, which reads as a file at the
// root, and a name cut to nothing reads `…/…:12-30`. The slash between them is a part of its own,
// outside both, so neither ellipsis can take it. The least the whole path needs is therefore the
// two ellipses, the slash and the marker; a box narrower than that clips the marker at its own
// edge, which is the caller's to prevent (the caption's layout rule says how it does).
//
// A copy of the path is one line. The parts are flex items, which a copy serializes as lines of
// their own (`.github/workflows`, `/ci.yml`, `:1-3`), so they are drawn `aria-hidden` and
// `select-none` and let every point through (`pointer-events-none`); what a copy, a selection's
// highlight and a screen reader meet is the path's text as one transparent run beside them. Both
// are in flow, in the one cell of a one-column grid, so the place is as wide as the wider of the
// two, and each has a reason to count. The run gives a drag that overshoots the place's end a line
// end to land on, as plain text does. The parts can be wider than their text: each cut part keeps
// `KEEPS_ELLIPSIS` (0.65em) and the name box leaves the directory as much (`NAME_LEAVES`), so a
// one-letter directory (git's own `t/`) or a one-character name needs more room than its letter,
// and given only the text's width the other part drew an ellipsis though the path fit. The track
// may still shrink below both (`minmax(0, max-content)`), and both items with it (`min-w-0`), so
// the caption can cut the place. The run comes first in the cell (`order-first`): Chromium resolves
// a point past the place's end to the nearest child of the grid, and of two in one cell it takes
// the first, which, were it the `select-none` drawing, left the drag nothing to land on, and 8 of
// 18 drags measured in the preview copied nothing of the place.
//
// The run's glyphs sit under the drawn ones, so its highlight marks what is drawn. As one text node
// it kerned across the slash, which the parts, flex items each, never do, and measured 0.39 to
// 0.61 px narrower than them for every path with a slash; split by plain spans it still kerned
// across them. The slash is therefore a span of its own with `font-kerning: none`, which Chromium
// shapes apart from its neighbours, as the drawing's slash is, and the two widths agree to the
// layout unit (measured in the preview). `forced-color-adjust-none` keeps the run transparent under
// forced colors, which would paint it under the parts and show its clipped tail beside a cut one.
// The run takes the selectability of the box the caller puts it in: a door (a `Button`) is
// `select-none`, and a label that should copy whole says `select-all` (`FigureCaption.tsx`).
//
// Rejected: the run laid over parts in flow (`absolute inset-0`), which left a drag ending past the
// place's last glyph nothing selectable to land on, so it copied nothing of the place; the parts
// laid over the run (`absolute inset-0`), the run the place's only width, which drew a false
// ellipsis on every path with a part narrower than 0.65em (`a/b.ts` read `a/b.…:1-3`, `lib/f/j`
// read `…/f/j:1-3`: 24 of 201 paths, in each of 25 fonts, sizes, scales and zooms, measured in the
// preview); each part of the run an `inline-block`, which measured the same but which Chromium's
// accessible name joins with spaces (`src/linked / place.ts :1-3`); and a `copy` handler that
// rewrites the clipboard, which fires only for a selection that starts inside the place, so a
// selection from the prose into the caption still copied three lines.

/** The least a cut part keeps: room for its ellipsis and no glyph beside it. Geist's ellipsis is
 * 0.572em wide and the narrowest glyph a path holds, `.`, 0.202em (measured at the caption's
 * 12px), so 0.65em draws the ellipsis alone. */
const KEEPS_ELLIPSIS = "min-w-[0.65em]";
/** The most the name and marker take beside a directory: the path less `KEEPS_ELLIPSIS`, so the
 * directory's ellipsis is never pushed out of the box by a name that does not fit either. */
const NAME_LEAVES = "max-w-[calc(100%_-_0.65em)]";

/** A path and its line marker, cut directory first, then name, never the marker. */
export function ElidedPath({ path, marker }: ElidedPathProps): ReactElement {
  const { dir, name } = splitPath(path);
  return (
    <span className="grid min-w-0 grid-cols-[minmax(0,max-content)] items-baseline">
      <span
        aria-hidden="true"
        className="pointer-events-none col-start-1 row-start-1 flex min-w-0 items-baseline select-none"
      >
        {dir !== "" && <Elided text={dir} from="front" className={KEEPS_ELLIPSIS} />}
        <span
          className={cn("flex shrink-0 items-baseline", dir === "" ? "max-w-full" : NAME_LEAVES)}
        >
          {dir !== "" && <span className="shrink-0">/</span>}
          <Elided text={name} from="end" className={KEEPS_ELLIPSIS} />
          <span className="shrink-0 font-mono text-text-faint">{marker}</span>
        </span>
      </span>
      <span className="order-first col-start-1 row-start-1 min-w-0 overflow-hidden whitespace-nowrap text-transparent forced-color-adjust-none">
        {dir !== "" && (
          <>
            {dir}
            <span className="[font-kerning:none]">/</span>
          </>
        )}
        {name}
        <span className="font-mono">{marker}</span>
      </span>
    </span>
  );
}

/** The whole path and marker as wrapping text, for a tooltip. Each segment and its slash is an
 * atomic inline box, so a line breaks between segments and nowhere else; a segment wider than the
 * line is capped at it (`max-w-full`) and breaks inside itself (`wrap-anywhere`, which, unlike
 * `break-word`, lowers the box's least width, so it does give way). The last segment carries the
 * marker, which never breaks. The root may shrink below its longest segment (`min-w-0`), because
 * the tooltip's popup is a flex box and a flex item does not shrink below its least width without
 * it. Rejected: `<wbr>` after each slash with `wrap-break-word`, which broke a segment that fit at
 * a hyphen and let one wider than the tooltip run out of its box. */
export function WholePath({ path, marker }: ElidedPathProps): ReactElement {
  const segments = path.split("/");
  const last = segments.length - 1;
  return (
    <span className="min-w-0">
      {segments.map((segment, index) => (
        // A path's segments never reorder, so the position is the identity; two may be equal.
        <span key={index} className="inline-block max-w-full wrap-anywhere">
          {segment}
          {index < last ? "/" : <span className="whitespace-nowrap">{marker}</span>}
        </span>
      ))}
    </span>
  );
}

type ElidedPathProps = {
  path: string;
  /** The line marker drawn after the path, as `lineMarker` spells it (`:12-30`). */
  marker: string;
};
