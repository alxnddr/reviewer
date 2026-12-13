import type { ReactElement } from "react";
import type { ReferenceSpan } from "../../../../shared/markdown";
import { Button } from "@/components/ui/button";
import { TooltipHint } from "@/components/ui/tooltip";
import { ElidedDirectory } from "@/components/ElidedDirectory";
import { FileTypeIcon } from "@/components/FileTypeIcon";
import type { ProseLinks } from "@/components/Markdown";
import { lineMarker } from "@/lib/document-figures";
import { splitPath } from "@/lib/split-path";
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

// A place that does not fit gives up its directory, from the front, and keeps its name and line
// marker: `…/caption/FigureCaption.tsx:1-3`. Cut from the right instead, two files of one deep
// directory — the usual pair in a `<Compare>` — read as the same stub twice, and the line marker,
// the one part a figure adds to the path, goes first. The directory is the rail heading's
// (`components/ElidedDirectory.tsx`, over `lib/split-path.ts`'s split), and the name sits in a
// box that never shrinks below itself (`shrink-0`) but never grows past the place either, so only
// once the directory is down to its ellipsis, and the name and marker still do not fit, does the
// name take an ellipsis too. The directory never goes below its ellipsis (`DIRECTORY_KEEPS`): cut
// to nothing, the slash the name carries would lead the place, and `/FigureCaption.tsx` reads as
// a file at the root; `…/FigureCaption.tsx` says a directory was cut. The name's box leaves that
// much room (`NAME_LEAVES`), or a long name would push the ellipsis out of the place.
// Every place is also `overflow-hidden`, so whatever the room, no glyph is drawn outside it.
// The two places of a `<Compare>` shrink in proportion to their widths, so the order holds within
// each place, not across them: a short place can reach its name while a long one keeps some of
// its directory. CSS has no priority between two flex items' children, and the usual pair, two
// files of one directory, is near enough in width for that not to show.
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

const OPEN_IN_DIFF = "Open in the diff";

/** The least a cut directory keeps: room for its ellipsis and no glyph beside it. Geist's
 * ellipsis is 0.572em wide and the narrowest glyph a path holds, `.`, 0.202em (measured at the
 * caption's 12px), so 0.65em draws the ellipsis alone. */
const DIRECTORY_KEEPS = "min-w-[0.65em]";
/** The most the name and marker take beside a directory: the place less `DIRECTORY_KEEPS`, so
 * the ellipsis is never pushed out of the place by a name that does not fit either. */
const NAME_LEAVES = "max-w-[calc(100%_-_0.65em)]";

/** One place, as a door into the diff where the surface can go there, else as a label. */
function Place({
  place: { path, span },
  links,
}: {
  place: FigurePlace;
  links: ProseLinks | undefined;
}): ReactElement {
  const { dir, name } = splitPath(path);
  const marker = lineMarker(span);
  const label = (
    <>
      {/* A flex row sets a glyph's bottom on the text's baseline; `top-[0.2em]` lowers it to
          where an inline glyph at `align-[-0.2em]` sits, a reference chip's (`Markdown.tsx`). */}
      <FileTypeIcon path={path} className="relative top-[0.2em] mr-1 size-3.5 shrink-0" />
      <span className="flex min-w-0 items-baseline">
        {dir !== "" && <ElidedDirectory dir={dir} className={DIRECTORY_KEEPS} />}
        <span
          className={cn("flex shrink-0 items-baseline", dir === "" ? "max-w-full" : NAME_LEAVES)}
        >
          {/* The slash rides with the name, outside the directory's rtl box, where a trailing
              neutral would be laid out at the box's left end. */}
          <span className="min-w-0 truncate">{dir === "" ? name : `/${name}`}</span>
          <span className="shrink-0 font-mono text-text-faint">{marker}</span>
        </span>
      </span>
    </>
  );
  // Only a place with a directory can lose anything to the narrowing, so only that one names
  // itself whole in its tooltip — the rail heading's rule; on a root-level file it would repeat
  // the caption.
  const whole = dir === "" ? null : `${path}${marker}`;
  return links !== undefined && links.paths.includes(path) ? (
    <TooltipHint
      content={
        whole === null ? (
          OPEN_IN_DIFF
        ) : (
          <span className="flex flex-col">
            <span>{whole}</span>
            <span className="opacity-70">{OPEN_IN_DIFF}</span>
          </span>
        )
      }
      side="top"
      align="center"
      className="break-all"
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
    <TooltipHint content={whole} side="top" align="center" className="break-all">
      <span className="flex min-w-0 items-baseline overflow-hidden leading-5">{label}</span>
    </TooltipHint>
  );
}

export function FigureCaption({ title, places, links }: FigureCaptionProps): ReactElement {
  return (
    <figcaption className="flex min-w-0 items-baseline gap-3 border-b border-border bg-border/20 px-3 py-1 text-xs text-text-muted">
      {title !== undefined && (
        <span className="min-w-0 flex-1 truncate font-medium text-foreground">{title}</span>
      )}
      {/* With a title the places step aside to the right; without one they are the caption. */}
      <span
        className={cn(
          "flex min-w-0 items-baseline gap-1.5",
          title !== undefined && "ml-auto max-w-[60%] shrink-0",
        )}
      >
        {places.map((place, index) => (
          // A figure's places are fixed by its attributes and never reorder, so the position is
          // the identity; two places may name the same file.
          <span key={index} className="flex min-w-0 items-baseline gap-1.5">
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
