import { type ReactElement } from "react";
import { AlertTriangle, ChevronDown, ChevronRight } from "lucide-react";
import { RAIL_ACTIVE_ITEM, RAIL_GLYPH, RailRow } from "@/components/rail";
import { cn } from "@/lib/utils";
import { TooltipHint } from "@/components/ui/tooltip";
import { ReadRing, readLabel } from "@/components/ReadRing";
import type { LayerRow } from "@/lib/layer-rows";

const INDENT_PX = 12;

const TWISTY_PX = 16;

export function rowDomId(id: string): string {
  return `layer-row-${id}`;
}

type LayerRowProps = {
  row: LayerRow;
  selected: boolean;
  current: boolean;
  expanded: boolean;
  onToggle: () => void;
};

export function TreeRow({
  row,
  selected,
  current,
  expanded,
  onToggle,
}: LayerRowProps): ReactElement {
  const glyph =
    row.kind === "uncovered" ? <AlertTriangle aria-hidden="true" className={RAIL_GLYPH} /> : null;

  return (
    <RailRow
      role="treeitem"
      id={rowDomId(row.id)}
      data-row-id={row.id}
      aria-selected={selected}
      aria-level={row.depth + 1}
      {...(row.expandable ? { "aria-expanded": expanded } : {})}
      indent={row.depth * INDENT_PX}
      selected={selected}
      quiet={!row.related}
      className={cn("pr-2", current && RAIL_ACTIVE_ITEM)}
    >
      {row.expandable ? (
        <button
          type="button"
          tabIndex={-1}
          aria-hidden="true"
          onClick={(event) => {
            event.stopPropagation();
            onToggle();
          }}
          style={{ width: TWISTY_PX }}
          className="flex h-full shrink-0 items-center justify-center text-text-muted hover:text-foreground"
        >
          {expanded ? (
            <ChevronDown className={RAIL_GLYPH} />
          ) : (
            <ChevronRight className={RAIL_GLYPH} />
          )}
        </button>
      ) : (
        <span style={{ width: TWISTY_PX }} className="shrink-0" />
      )}
      {glyph}
      {row.ordinal !== null && <span className="shrink-0 tabular-nums">{row.ordinal}</span>}
      <TooltipHint
        side="right"
        align="center"
        content={
          row.summary === null ? (
            row.label
          ) : (
            <div className="flex flex-col gap-0.5">
              <span>{row.label}</span>
              <span className="text-background/70">{row.summary}</span>
            </div>
          )
        }
      >
        <span className="min-w-0 flex-1 truncate text-sm">{row.label}</span>
      </TooltipHint>
      {row.outdated && <span className="shrink-0 text-xs text-text-muted">Outdated</span>}
      {row.read.read > 0 && (
        <TooltipHint side="right" align="center" content={readLabel(row.read)}>
          <span className="flex shrink-0 items-center">
            <ReadRing tally={row.read} />
          </span>
        </TooltipHint>
      )}
    </RailRow>
  );
}
