import type { ReactElement, ReactNode } from "react";
import type { ReferenceSpan } from "../../../../shared/markdown";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { TooltipHint } from "@/components/ui/tooltip";
import { FileTypeIcon } from "@/components/FileTypeIcon";
import { lineMarker } from "@/lib/document-figures";
import { HeadLines } from "./HeadLines";

// A reference to a file the diff does not carry — `[the ack handler](src/server/acks.ts:20-34)` —
// followed. The file is unchanged, so there is nothing in the diff pane to send the reader to:
// navigating there would land on a file that is not in the list, or on nothing. Instead the lines
// open where the reference is, in a popover over the prose, read at the review's head and drawn
// by the same body a `<Code>` excerpt is (`HeadLines`). The reader reads them and is still in the
// sentence they were reading; Escape or a click away puts the page back exactly as it was, which
// is also why this is not a navigation and records no step in history.
//
// The chip is the in-diff chip's twin (`Markdown`'s `FileChip`: the file's glyph, the label, the
// line marker in mono) with a dashed edge — the one mark that says "not in this diff, opens here"
// before it is clicked, as the dead reference's faint edge says "not here at all". The popover's
// open state is the library's own and is meant to be lost: it is a glance, and nobody expects to
// find it still open on coming back to the overview.
//
// The gate holds what this opens (`tools/review-validator.ts`): the file is there at the head and
// the lines are inside it, so a reader of a gated review only meets the quiet misses in
// `HeadLines` when the branch has moved on or the artifact was never gated.

type OutsideReferenceProps = {
  label: ReactNode;
  path: string;
  span: ReferenceSpan | null;
};

export function OutsideReference({ label, path, span }: OutsideReferenceProps): ReactElement {
  return (
    <Popover>
      <TooltipHint content="Outside this diff — read it here" side="top" align="center">
        <PopoverTrigger
          render={
            <Button
              type="button"
              variant="chrome"
              size="xs"
              className="mx-0.5 inline-block h-auto rounded-[5px] border border-dashed border-border-strong px-1.5 align-baseline text-sm leading-5 text-foreground"
            />
          }
        >
          <FileTypeIcon path={path} className="mr-1 inline size-3.5 align-[-0.2em]" />
          {label}
          {span !== null && (
            <span className="font-mono text-xs text-text-muted">{lineMarker(span)}</span>
          )}
        </PopoverTrigger>
      </TooltipHint>
      <PopoverContent className="w-[min(44rem,calc(100vw-4rem))] bg-diff-surface">
        <div className="flex min-w-0 items-baseline gap-3 border-b border-border bg-border/20 px-3 py-1 text-xs text-text-muted">
          <span className="min-w-0 truncate">
            <FileTypeIcon path={path} className="mr-1 inline size-3.5 align-[-0.2em]" />
            {path}
            {span !== null && <span className="font-mono text-text-faint">{lineMarker(span)}</span>}
          </span>
          <span className="ml-auto shrink-0">Unchanged by this diff</span>
        </div>
        <HeadLines path={path} span={span} />
      </PopoverContent>
    </Popover>
  );
}
