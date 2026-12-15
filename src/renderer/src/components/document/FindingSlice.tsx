import { useMemo, type ReactElement } from "react";
import { ArrowRight } from "lucide-react";
import type { ReviewAnchor } from "../../../../shared/review";
import { Button } from "@/components/ui/button";
import { FileTypeIcon } from "@/components/FileTypeIcon";
import { lineMarker, planAnchorSlice, type FigureFiles } from "@/lib/document-figures";
import { SliceLines } from "./DiffSlice";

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
