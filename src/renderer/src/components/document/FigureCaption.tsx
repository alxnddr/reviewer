import type { ReactElement } from "react";
import type { ReferenceSpan } from "../../../../shared/markdown";
import { Button } from "@/components/ui/button";
import { TooltipHint } from "@/components/ui/tooltip";
import { ElidedPath, WholePath } from "@/components/ElidedPath";
import { FileTypeIcon } from "@/components/FileTypeIcon";
import type { ProseLinks } from "@/components/Markdown";
import { lineMarker } from "@/lib/document-figures";
import { cn } from "@/lib/utils";

// The line over a code figure in the document: the author's caption when they wrote one, and
// always the place the code is from — the file's own glyph, its path and the lines, spelt as a
// reference is (`lib/document-figures.ts`'s `lineMarker`). Chrome, so it sets in the shell sans
// at the small size, on the tinted ground the diff's own headers use.
//
// The place is the way *into* the code when the surface navigates: the same verb a reference's
// chip takes (`ProseLinks.onSelect`), so a figure and a sentence that name the same lines land
// the reader on the same place, by the same store action, recording the same step in history
// as a chip does. Where the surface cannot go there — a file outside the
// soloed chapter, a surface with no links — it is a label and not a dead button.

// A `<Compare>` names two places, left then right, joined by an arrow in the faint ink — the
// direction a reader reads the comparison in. Each is its own door, by the same rule.

// A place is its file's glyph and its path, which `ElidedPath` draws: when the place is narrow
// the path gives up its directory from the front, then its name from the end, and never its line
// marker; a cut part always shows its ellipsis; and a copy of it is one line. Every place is also
// `overflow-hidden`, so whatever the room, no glyph is drawn outside it.
//
// How much room a place gets is this caption's rule, and it is the one decision here: each place
// is promised `PLACE_ROOM` (8rem) on its line, the icon, the path's two ellipses, its slash and a
// marker of twelve characters (`:10000-10099`) with a little to spare, or the caption gives it a
// line of its own. So, measured against the caption's own width (it is a size container), with a
// title the places share its line only while they would get that much beside it inside their 60%
// (`PLACES_BESIDE_TITLE`: 13.5rem for one place, 30rem for a pair); narrower, they go on a line of
// their own under the title. A `<Compare>`'s two places share a line only while each would get it
// (`PAIR_ON_ONE_LINE`, 18rem); narrower, they stack, the right one under the left, led by its arrow,
// unless both are short enough to fit together anyway. The two share their line equally (`basis-0
// grow`), a short one handing what it does not need to the long one (`max-w-max`), because shrunk
// in proportion to their widths a short place lost its marker beside a long one. Thresholds in rem,
// not in the paths' lengths, because CSS can measure a box but not choose between a place's
// minimum and its content; a short caption therefore moves under its title a little sooner than it
// had to, which is the price of one rule that holds for every path. A caption that wraps is one or
// two lines taller; it is laid out in the same first layout as the reservation under it
// (`lib/document-figures.ts` reserves the code's rows, not the caption), so the page is at its
// final height on mount and the overview's scroll return is unaffected.
//
// The promise holds down to a figure 202px wide: the narrowest a figure is drawn at the smallest
// window (800px) with the rail dragged as wide as it goes, nested in a list item inside a callout
// inside a list item, is 242px, and the rule keeps a 40px margin under that. Narrower still (a
// deeper nesting), a place has less than its least and clips its marker at its own edge; nothing
// is drawn outside its box, and nothing overlaps.
//
// The trap this replaced: a linked place is a `Button`, whose base classes (`ui/button.tsx`) say
// `shrink-0` and `inline-flex`. A caption that handed it `min-w-0 truncate` set neither property,
// so the button kept its full width inside a wrapper that did shrink, and a long path was drawn
// over the next place and past the figure's edge. `Place` therefore states the button's flex
// item and flex box outright (`shrink`, `flex`, `items-baseline`, `justify-start`, `gap-0`),
// which `cn`'s merge lets win over the base.

/** One place a figure's code is from. */
export type FigurePlace = { path: string; span: ReferenceSpan };

type FigureCaptionProps = {
  title: string | undefined;
  places: readonly FigurePlace[];
  links: ProseLinks | undefined;
};

type PlaceProps = {
  place: FigurePlace;
  links: ProseLinks | undefined;
};

const OPEN_IN_DIFF = "Open in the diff";

/** A titled caption's places beside the title, capped so the title keeps 40%, unless the caption
 * is narrower than `PLACES_BESIDE_TITLE`, where they take a line of their own under it. Two places
 * need 2 × `PLACE_ROOM` and the arrow (18rem) inside 60%, so 30rem; one place needs `PLACE_ROOM`
 * (8rem), so 13.5rem. Tailwind reads class names whole, so each threshold is spelt out. */
const PLACES_BESIDE_TITLE = {
  one: "ml-auto max-w-[60%] shrink-0 @max-[13.5rem]:ml-0 @max-[13.5rem]:max-w-none @max-[13.5rem]:basis-full",
  pair: "ml-auto max-w-[60%] shrink-0 @max-[30rem]:ml-0 @max-[30rem]:max-w-none @max-[30rem]:basis-full",
} as const;

/** One place of a pair: an equal share of the line, never more than it needs, and under 18rem
 * (2 × `PLACE_ROOM` and the arrow) a line of its own unless both fit at their full width. */
const PAIR_ON_ONE_LINE = "basis-0 grow max-w-max @max-[18rem]:basis-full";

/** One place, as a door into the diff where the surface can go there, else as a label. */
function Place({ place: { path, span }, links }: PlaceProps): ReactElement {
  const marker = lineMarker(span);
  const label = (
    <>
      {/* A flex row sets a glyph's bottom on the text's baseline; `top-[0.2em]` lowers it to
          where an inline glyph at `align-[-0.2em]` sits, a reference chip's (`Markdown.tsx`). */}
      <FileTypeIcon path={path} className="relative top-[0.2em] mr-1 size-3.5 shrink-0" />
      <ElidedPath path={path} marker={marker} />
    </>
  );
  // A place with a directory names itself whole in its tooltip, the rail heading's rule; on a
  // root-level file it would repeat the caption. The path may break after a slash, and inside a
  // segment only when the segment alone is wider than the tooltip.
  const whole = path.includes("/") ? <WholePath path={path} marker={marker} /> : null;
  return links !== undefined && links.paths.includes(path) ? (
    <TooltipHint
      content={
        whole === null ? (
          OPEN_IN_DIFF
        ) : (
          <span className="flex flex-col">
            {whole}
            <span className="opacity-70">{OPEN_IN_DIFF}</span>
          </span>
        )
      }
      side="top"
      align="center"
      className="wrap-break-word"
    >
      <Button
        type="button"
        variant="chrome"
        size="xs"
        onClick={() => links.onSelect(path, span)}
        className="-mx-1 flex h-auto min-w-0 shrink items-baseline justify-start gap-0 overflow-hidden px-1 text-xs leading-5"
      >
        {label}
      </Button>
    </TooltipHint>
  ) : (
    // `select-all`: a selection that touches a label takes the whole place, so a copy of it is
    // the path and marker as drawn, ready for a terminal, never a fragment of a cut path.
    <TooltipHint content={whole} side="top" align="center" className="wrap-break-word">
      <span className="flex min-w-0 items-baseline overflow-hidden leading-5 select-all">
        {label}
      </span>
    </TooltipHint>
  );
}

export function FigureCaption({ title, places, links }: FigureCaptionProps): ReactElement {
  return (
    <figcaption className="@container flex min-w-0 flex-wrap items-baseline gap-x-3 border-b border-border bg-border/20 px-3 py-1 text-xs text-text-muted">
      {title !== undefined && (
        <span className="min-w-0 flex-1 truncate font-medium text-foreground">{title}</span>
      )}
      {/* With a title the places step aside to the right; without one they are the caption. */}
      <span
        className={cn(
          "flex min-w-0 flex-wrap items-baseline gap-x-1.5",
          title !== undefined && PLACES_BESIDE_TITLE[places.length > 1 ? "pair" : "one"],
        )}
      >
        {places.map((place, index) => (
          // A figure's places are fixed by its attributes and never reorder, so the position is
          // the identity; two places may name the same file.
          <span
            key={index}
            className={cn(
              "flex min-w-0 items-baseline gap-1.5",
              places.length > 1 && PAIR_ON_ONE_LINE,
            )}
          >
            {index > 0 && (
              <span aria-hidden="true" className="text-text-faint">
                →
              </span>
            )}
            <Place place={place} links={links} />
          </span>
        ))}
      </span>
    </figcaption>
  );
}
