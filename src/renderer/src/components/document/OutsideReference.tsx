import type { ReactElement, ReactNode } from "react";
import type { ReferenceSpan } from "../../../../shared/markdown";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { TooltipHint } from "@/components/ui/tooltip";
import { FileTypeIcon } from "@/components/FileTypeIcon";
import { lineMarker } from "@/lib/document-figures";
import { HeadLines } from "./HeadLines";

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
