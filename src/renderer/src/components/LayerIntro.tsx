import type { ReactElement } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import type { ReviewLayer } from "../../../shared/review";
import type { PullRequest } from "../../../shared/pull-request";
import type { FitToContentRefs } from "@/lib/fit-panel";
import { layerBandProse } from "@/lib/layer-prose";
import type { FigureFiles } from "@/lib/document-figures";
import type { HeadSource } from "@/lib/head-files";
import { isFullyRead, type ReadTally } from "@/lib/read-progress";
import { Button } from "@/components/ui/button";
import { TooltipHint } from "@/components/ui/tooltip";
import { ReadRing, readLabel } from "@/components/ReadRing";
import { Markdown, type ProseLinks } from "@/components/Markdown";
import type { ChapterLinks } from "@/lib/chapter-link";
import type { FindingLinks } from "@/lib/finding-link";
import { cn } from "@/lib/utils";

type LayerIntroProps = {
  layer: ReviewLayer;
  ordinal: string | null;
  hasPrev: boolean;
  hasNext: boolean;
  onStepLayer: (direction: 1 | -1) => void;
  readTally: ReadTally;
  onToggleRead: () => void;
  filePaths: string[];
  figures: FigureFiles;
  head: HeadSource | null;
  chapters: ChapterLinks;
  findings: FindingLinks;
  onSelectReference: ProseLinks["onSelect"];
  github: PullRequest | null;
  collapsed: boolean;
  onToggleCollapsed: () => void;
  fill: boolean;
  fit?: FitToContentRefs;
};

export function LayerIntro({
  layer,
  ordinal,
  hasPrev,
  hasNext,
  onStepLayer,
  readTally,
  onToggleRead,
  filePaths,
  figures,
  head,
  chapters,
  findings,
  onSelectReference,
  github,
  collapsed,
  onToggleCollapsed,
  fill,
  fit,
}: LayerIntroProps): ReactElement {
  const content = layerBandProse(layer);

  return (
    <section className={cn("bg-diff-surface", sectionLayout(fill, collapsed))}>
      <div
        className={cn("flex w-full shrink-0 items-center gap-3 pl-6 pr-3.5", !collapsed && "h-11")}
      >
        <h2 className="flex min-w-0 flex-1 items-baseline gap-2">
          {ordinal !== null && (
            <span className="shrink-0 text-title font-medium tabular-nums text-foreground">
              {ordinal}
            </span>
          )}
          <Button
            type="button"
            variant="link"
            onClick={onToggleCollapsed}
            aria-expanded={!collapsed}
            className="-ml-2 h-8 max-w-full justify-start px-2 text-title font-medium text-foreground hover:no-underline"
          >
            <TooltipHint content={layer.label} whenTruncated side="bottom" align="start">
              <span className="min-w-0 truncate">{layer.label}</span>
            </TooltipHint>
          </Button>
        </h2>
        <div className="ml-auto flex shrink-0 items-center gap-0.5">
          <Button
            variant="chrome"
            size="icon-sm"
            aria-label="Previous layer"
            disabled={!hasPrev}
            onClick={() => onStepLayer(-1)}
          >
            <ChevronLeft aria-hidden="true" />
          </Button>
          <Button
            variant="chrome"
            size="icon-sm"
            aria-label="Next layer"
            disabled={!hasNext}
            onClick={() => onStepLayer(1)}
          >
            <ChevronRight aria-hidden="true" />
          </Button>
          <ReadToggle readTally={readTally} onToggleRead={onToggleRead} />
        </div>
      </div>
      {!collapsed && content !== null && (
        <div
          ref={fit?.viewportRef}
          className={cn("overflow-y-auto pb-3", fill ? "min-h-0 flex-1" : "max-h-48")}
        >
          <Markdown
            ref={fit?.contentRef}
            text={content.text}
            links={{ paths: filePaths, onSelect: onSelectReference }}
            tier={content.tier}
            figures={figures}
            head={head}
            chapters={chapters}
            findings={findings}
            github={github}
            className="max-w-3xl space-y-2 px-6 text-base leading-relaxed text-foreground select-text"
          />
        </div>
      )}
    </section>
  );
}

type ReadToggleProps = Pick<LayerIntroProps, "readTally" | "onToggleRead">;

function sectionLayout(fill: boolean, collapsed: boolean): string {
  if (fill) {
    return "flex h-full min-h-0 flex-col";
  }
  return collapsed
    ? "flex h-11 shrink-0 items-center border-b border-border"
    : "shrink-0 border-b border-border";
}

function ReadToggle({ readTally, onToggleRead }: ReadToggleProps): ReactElement | null {
  if (readTally.total <= 0) {
    return null;
  }
  const complete = isFullyRead(readTally);
  return (
    <TooltipHint
      side="bottom"
      align="end"
      content={
        complete
          ? `Layer read — click to mark its ${readTally.total === 1 ? "file" : `${readTally.total} files`} unread`
          : `${readLabel(readTally)} — click to mark the layer read`
      }
    >
      <Button
        variant="chrome"
        size="icon-sm"
        aria-pressed={complete}
        aria-label={complete ? "Mark this layer unread" : "Mark this layer read"}
        onClick={onToggleRead}
      >
        <ReadRing tally={readTally} className="size-3.5" />
      </Button>
    </TooltipHint>
  );
}
