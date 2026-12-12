import type { ReactElement } from "react";
import type { ReferenceSpan } from "../../../../shared/markdown";
import { Button } from "@/components/ui/button";
import { TooltipHint } from "@/components/ui/tooltip";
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
// the reader on the same place, by the same store action, ending or starting a trip from the
// overview exactly as a chip does. Where the surface cannot go there — a file outside the
// soloed chapter, a surface with no links — it is a label and not a dead button.

// A `<Compare>` names two places, left then right, joined by an arrow in the faint ink — the
// direction a reader reads the comparison in. Each is its own door, by the same rule.

/** One place a figure's code is from. */
export type FigurePlace = { path: string; span: ReferenceSpan };

type FigureCaptionProps = {
  title: string | undefined;
  places: readonly FigurePlace[];
  links: ProseLinks | undefined;
};

/** One place, as a door into the diff where the surface can go there, else as a label. */
function Place({
  place: { path, span },
  links,
  className,
}: {
  place: FigurePlace;
  links: ProseLinks | undefined;
  className: string;
}): ReactElement {
  const label = (
    <>
      <FileTypeIcon path={path} className="mr-1 inline size-3.5 align-[-0.2em]" />
      {path}
      <span className="font-mono text-text-faint">{lineMarker(span)}</span>
    </>
  );
  return links !== undefined && links.paths.includes(path) ? (
    <TooltipHint content="Open in the diff" side="top" align="center">
      <Button
        type="button"
        variant="chrome"
        size="xs"
        onClick={() => links.onSelect(path, span)}
        className={cn("-mx-1 inline-block h-auto px-1 text-xs leading-5", className)}
      >
        {label}
      </Button>
    </TooltipHint>
  ) : (
    <span className={cn("leading-5", className)}>{label}</span>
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
            <Place place={place} links={links} className="min-w-0 truncate" />
          </span>
        ))}
      </span>
    </figcaption>
  );
}
