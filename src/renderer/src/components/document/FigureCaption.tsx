import type { ReactElement } from "react";
import type { ReferenceSpan } from "../../../../shared/markdown";
import { Button } from "@/components/ui/button";
import { TooltipHint } from "@/components/ui/tooltip";
import { ElidedPath, WholePath } from "@/components/ElidedPath";
import { FileTypeIcon } from "@/components/FileTypeIcon";
import type { ProseLinks } from "@/components/Markdown";
import { lineMarker } from "@/lib/document-figures";
import { cn } from "@/lib/utils";

type FigurePlace = { path: string; span: ReferenceSpan };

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

// Tailwind reads class names whole, so each container threshold is spelt out.
const PLACES_BESIDE_TITLE = {
  one: "ml-auto max-w-[60%] shrink-0 @max-[13.5rem]:ml-0 @max-[13.5rem]:max-w-none @max-[13.5rem]:basis-full",
  pair: "ml-auto max-w-[60%] shrink-0 @max-[30rem]:ml-0 @max-[30rem]:max-w-none @max-[30rem]:basis-full",
} as const;

const PAIR_ON_ONE_LINE = "basis-0 grow max-w-max @max-[18rem]:basis-full";

function Place({ place: { path, span }, links }: PlaceProps): ReactElement {
  const marker = lineMarker(span);
  const label = (
    <>
      <FileTypeIcon path={path} className="relative top-[0.2em] mr-1 size-3.5 shrink-0" />
      <ElidedPath path={path} marker={marker} />
    </>
  );
  const whole = path.includes("/") ? <WholePath path={path} marker={marker} /> : null;
  return links !== undefined && links.paths.includes(path) ? (
    <TooltipHint
      content={
        whole === null ? (
          OPEN_IN_DIFF
        ) : (
          <span className="flex min-w-0 flex-col">
            {whole}
            <span className="opacity-70">{OPEN_IN_DIFF}</span>
          </span>
        )
      }
      side="top"
      align="center"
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
    <TooltipHint content={whole} side="top" align="center">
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
      <span
        className={cn(
          "flex min-w-0 flex-wrap items-baseline gap-x-1.5",
          title !== undefined && PLACES_BESIDE_TITLE[places.length > 1 ? "pair" : "one"],
        )}
      >
        {places.map((place, index) => (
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
