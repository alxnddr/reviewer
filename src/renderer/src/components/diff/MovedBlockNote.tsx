import type { ReactElement } from "react";
import { ArrowLeftRight } from "lucide-react";
import type { MovedSlot } from "../../../../shared/diff/moved-annotations";
import type { ReferenceSpan } from "../../../../shared/markdown";
import { Button } from "@/components/ui/button";
import { ElidedPath } from "@/components/ElidedPath";
import { FileTypeIcon } from "@/components/FileTypeIcon";

type MovedBlockNoteProps = {
  slot: MovedSlot;
  onFollow: (path: string, span: ReferenceSpan) => void;
};

function endLabel(span: MovedSlot["other"]): string {
  return span.startLine === span.endLine
    ? `:${span.startLine}`
    : `:${span.startLine}-${span.endLine}`;
}

export function MovedBlockNote({ slot, onFollow }: MovedBlockNoteProps): ReactElement {
  const { other } = slot;
  const marker = endLabel(other);
  return (
    <div className="bg-comment-band py-1 pr-4 pl-14 text-xs text-text-muted">
      <span className="inline-flex max-w-full flex-wrap items-center gap-x-1 whitespace-nowrap">
        <ArrowLeftRight className="size-3.5 shrink-0" aria-hidden="true" />
        {slot.end === "to" ? "Moved from" : "Moved to"}
        <Button
          type="button"
          variant="chrome"
          size="xs"
          aria-label={`Go to ${other.file}${marker}`}
          onClick={() =>
            onFollow(other.file, {
              side: other.side,
              startLine: other.startLine,
              endLine: other.endLine,
            })
          }
          // Button's base is shrink-0: shrink, basis and overflow keep the chip inside a split lane.
          className="mx-0.5 h-auto min-w-0 shrink grow basis-[9rem] max-w-max justify-start gap-0 overflow-hidden rounded-[5px] bg-field px-1.5 text-xs leading-5 text-foreground hover:bg-border"
        >
          <FileTypeIcon path={other.file} className="mr-1 size-3" />
          <ElidedPath path={other.file} marker={marker} />
        </Button>
        <span className="shrink-0 text-text-faint">
          {slot.lines} {slot.lines === 1 ? "line" : "lines"}
        </span>
      </span>
    </div>
  );
}
