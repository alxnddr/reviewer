import { useMemo, type ReactElement } from "react";
import { ArrowRight } from "lucide-react";
import type { ReviewAnchor } from "../../../../shared/review";
import { Button } from "@/components/ui/button";
import { FileTypeIcon } from "@/components/FileTypeIcon";
import { lineMarker, planAnchorSlice, type FigureFiles } from "@/lib/document-figures";
import { SliceLines } from "./DiffSlice";

// The lines a finding is about, in its open row on the Summary: the comment's own anchor cut
// from the loaded diff and drawn by the `<Diff>` figure's code (`SliceLines`), so the reader
// reads the claim against the code without leaving the page, in the diff pane's own surface and
// the worker pool every figure draws in. A frozen review cuts from its embedded patch, which is
// the same `files`.
//
// Its header is the place and the way into the diff — **Open in diff**, the row's one door to
// the finding's card (`openLayerComment`, or `focusComment` for a finding no chapter claims),
// handed in as `onOpen` because a figure reads no store. Not the `<Diff>` caption, whose place is
// a reference's door (`focusReference`: the lines, with no comment focused); this door lands on
// the card, ringed, which is what a reader leaving a finding for its code is after. The row draws
// no second Open in diff while this one is on screen; a finding whose anchor no longer places
// draws no slice, and the row keeps its own door for it.
//
// Here rather than beside the page because it is a figure, held to the figures' rules
// (`figures.test.ts`): no state, no store, render props by name, never off the worker pool. The
// row reserves its height from the anchor's line count while the diff is coming (`planSlice`'s
// `loading`, up to `MAX_RESERVED_ROWS`) and from the slice's rows once it is here, so an open
// row is its final height when the Summary mounts and Back's pixel position lands where it was
// read.

type FindingSliceProps = {
  files: FigureFiles;
  anchor: ReviewAnchor;
  onOpen: () => void;
};

export function FindingSlice({ files, anchor, onOpen }: FindingSliceProps): ReactElement {
  const plan = useMemo(() => planAnchorSlice(files, anchor), [files, anchor]);
  return (
    <figure className="overflow-hidden rounded-md border border-border bg-diff-surface">
      <figcaption className="flex min-w-0 items-center gap-3 border-b border-border bg-border/20 py-0.5 pr-1 pl-3 text-xs text-text-muted">
        <span className="min-w-0 truncate leading-5">
          <FileTypeIcon path={anchor.file} className="mr-1 inline size-3.5 align-[-0.2em]" />
          {anchor.file}
          <span className="font-mono text-text-faint">{lineMarker(anchor)}</span>
        </span>
        <Button
          variant="ghost"
          size="xs"
          className="ml-auto shrink-0 text-primary"
          onClick={onOpen}
        >
          Open in diff
          <ArrowRight aria-hidden="true" data-icon="inline-end" />
        </Button>
      </figcaption>
      <SliceLines plan={plan} side={anchor.side} focus={undefined} />
    </figure>
  );
}
