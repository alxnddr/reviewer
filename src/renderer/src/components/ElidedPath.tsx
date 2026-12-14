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
// `select-none`, and the path's text is one transparent run laid over them, which is what a copy,
// a selection's highlight and a screen reader meet. The run takes the selectability of the box the
// caller puts it in: a door (a `Button`) is `select-none`, and a label that should copy whole says
// `select-all` (`FigureCaption.tsx`). Rejected: a `copy` handler that rewrites the clipboard, which
// fires only for a selection that starts inside the place, so a selection from the prose into the
// caption still copied three lines.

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
    <span className="relative flex min-w-0 items-baseline">
      <span aria-hidden="true" className="flex min-w-0 items-baseline select-none">
        {dir !== "" && <Elided text={dir} from="front" className={KEEPS_ELLIPSIS} />}
        <span
          className={cn("flex shrink-0 items-baseline", dir === "" ? "max-w-full" : NAME_LEAVES)}
        >
          {dir !== "" && <span className="shrink-0">/</span>}
          <Elided text={name} from="end" className={KEEPS_ELLIPSIS} />
          <span className="shrink-0 font-mono text-text-faint">{marker}</span>
        </span>
      </span>
      <span className="absolute inset-0 overflow-hidden whitespace-nowrap text-transparent">
        {path}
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
