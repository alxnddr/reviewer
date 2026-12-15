import { useEffect, useMemo, useState, type KeyboardEvent, type ReactElement } from "react";
import { AlertTriangle, ChevronDown, ChevronRight, Layers as LayersIcon } from "lucide-react";
import type { ReviewLayer } from "../../../shared/review";
import { clamp } from "../../../shared/clamp";
import type { PatchFile } from "../../../shared/diff/patch";
import type { FitToContentRefs } from "@/lib/fit-panel";
import { layerOutline, resolveLayerScroll } from "../../../shared/layers";
import { coverageFor } from "@/lib/soloed-diff";
import { layerTally, NO_READ_FILES, type ReadTally } from "@/lib/read-progress";
import { useScrollIntoViewById } from "@/lib/use-scroll-into-view";
import { RAIL_ACTIVE_ITEM, RAIL_GLYPH, RAIL_LIST, RailRow, RailSection } from "@/components/rail";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { TooltipHint } from "@/components/ui/tooltip";
import { ReadRing, readLabel } from "@/components/ReadRing";
import { selectActiveSlice, useReviewStore } from "@/stores/review";
import { isDocument } from "@/stores/review/slice";

const INDENT_PX = 12;
const TWISTY_PX = 16;

const NO_TALLY: ReadTally = { read: 0, total: 0 };

const EMPTY_LAYERS: ReviewLayer[] = [];
const EMPTY_FILES: PatchFile[] = [];

function rowDomId(id: string): string {
  return `layer-row-${id}`;
}

type Row = {
  id: string;
  kind: "layer" | "uncovered";
  depth: number;
  ordinal: string | null;
  label: string;
  summary: string | null;
  expandable: boolean;
  hidden: boolean;
  outdated: boolean;
  related: boolean;
  read: ReadTally;
};

type LayerRowProps = {
  row: Row;
  selected: boolean;
  current: boolean;
  expanded: boolean;
  onToggle: () => void;
};

function TreeRow({ row, selected, current, expanded, onToggle }: LayerRowProps): ReactElement {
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

type LayerListProps = {
  expanded: boolean;
  onToggleExpanded: () => void;
  fit?: FitToContentRefs;
};

export function LayerList({
  expanded,
  onToggleExpanded,
  fit,
}: LayerListProps): ReactElement | null {
  const layers = useReviewStore((state) => selectActiveSlice(state)?.layers ?? EMPTY_LAYERS);
  const activeLayerId = useReviewStore((state) => selectActiveSlice(state)?.activeLayerId ?? null);
  const onPage = useReviewStore((state) => isDocument(selectActiveSlice(state)?.surface ?? "diff"));
  const files = useReviewStore((state) => {
    const diff = selectActiveSlice(state)?.diff;
    return diff !== undefined && diff.phase === "loaded" ? diff.files : EMPTY_FILES;
  });
  const frozen = useReviewStore(
    (state) => selectActiveSlice(state)?.reviewDiff?.kind === "frozenPatch",
  );
  const setActiveLayer = useReviewStore((state) => state.setActiveLayer);
  const readFiles = useReviewStore((state) => selectActiveSlice(state)?.readFiles ?? NO_READ_FILES);

  const summary = useMemo(() => coverageFor(files, layers), [files, layers]);
  const uncovered = layers.length === 0 ? null : summary.uncoveredLayer;

  const outline = useMemo(() => layerOutline(layers), [layers]);

  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());

  const outdatedIds = useMemo(() => {
    const ids = new Set<string>();
    for (const layer of layers) {
      if (resolveLayerScroll(layer, layers, files, frozen).kind === "outdated") {
        ids.add(layer.id);
      }
    }
    return ids;
  }, [layers, files, frozen]);

  const tallies = useMemo(() => {
    const byId = new Map<string, ReadTally>();
    for (const layer of layers) {
      byId.set(layer.id, layerTally(files, layer, layers, readFiles));
    }
    if (uncovered !== null) {
      byId.set(uncovered.id, layerTally(files, uncovered, layers, readFiles));
    }
    return byId;
  }, [layers, files, readFiles, uncovered]);

  const rows = useMemo((): Row[] => {
    const active = outline.find((entry) => entry.layer.id === activeLayerId);
    const related = new Set([
      ...(active?.subtree ?? []).map((layer) => layer.id),
      ...(active?.ancestors ?? []).map((layer) => layer.id),
    ]);
    const hiddenIds = new Set<string>();
    const layerRows = outline.map((entry): Row => {
      const hidden = entry.ancestors.some((ancestor) => hiddenIds.has(ancestor.id));
      if (hidden || collapsed.has(entry.layer.id)) {
        hiddenIds.add(entry.layer.id);
      }
      return {
        id: entry.layer.id,
        kind: "layer",
        depth: entry.depth,
        ordinal: entry.ordinal,
        label: entry.layer.label,
        summary: entry.layer.summary ?? null,
        expandable: entry.children.length > 0,
        hidden,
        outdated: outdatedIds.has(entry.layer.id),
        related: related.has(entry.layer.id),
        read: tallies.get(entry.layer.id) ?? NO_TALLY,
      };
    });
    return [
      ...layerRows,
      ...(uncovered === null
        ? []
        : [
            {
              id: uncovered.id,
              kind: "uncovered" as const,
              depth: 0,
              ordinal: null,
              label: "Not covered",
              summary: uncovered.summary ?? null,
              expandable: false,
              hidden: false,
              outdated: false,
              related: false,
              read: tallies.get(uncovered.id) ?? NO_TALLY,
            },
          ]),
    ];
  }, [outline, collapsed, outdatedIds, uncovered, activeLayerId, tallies]);

  const [cursorId, setCursorId] = useState<string | null>(null);
  const selectedId = activeLayerId;
  const currentId = selectedId ?? cursorId;

  useEffect(() => {
    if (activeLayerId === null) {
      return;
    }
    const entry = outline.find((candidate) => candidate.layer.id === activeLayerId);
    if (entry === undefined || entry.ancestors.length === 0) {
      return;
    }
    setCollapsed((current) => {
      if (!entry.ancestors.some((ancestor) => current.has(ancestor.id))) {
        return current;
      }
      const next = new Set(current);
      for (const ancestor of entry.ancestors) {
        next.delete(ancestor.id);
      }
      return next;
    });
  }, [activeLayerId, outline]);

  useScrollIntoViewById(selectedId === null ? null : rowDomId(selectedId), { block: "nearest" }, [
    selectedId,
    rows,
  ]);

  if (layers.length === 0) {
    return null;
  }

  const visible = rows.filter((row) => !row.hidden);

  const select = (id: string): void => setActiveLayer(id);

  const toggle = (id: string): void =>
    setCollapsed((current) => {
      const next = new Set(current);
      if (!next.delete(id)) {
        next.add(id);
      }
      return next;
    });

  const rowAtEvent = (target: EventTarget | null): Row | null => {
    if (!(target instanceof HTMLElement)) {
      return null;
    }
    const element = target.closest("[data-row-id]");
    if (!(element instanceof HTMLElement)) {
      return null;
    }
    return rows.find((row) => row.id === element.dataset["rowId"]) ?? null;
  };

  const step = (direction: 1 | -1): void => {
    if (visible.length === 0) {
      return;
    }
    const index = visible.findIndex((row) => row.id === currentId);
    const next =
      index === -1
        ? direction === 1
          ? 0
          : visible.length - 1
        : clamp(index + direction, 0, visible.length - 1);
    const target = visible[next];
    if (target !== undefined) {
      select(target.id);
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    const current = rows.find((row) => row.id === currentId) ?? null;
    switch (event.key) {
      case "ArrowDown":
        event.preventDefault();
        step(1);
        break;
      case "ArrowUp":
        event.preventDefault();
        step(-1);
        break;
      case "ArrowRight": {
        event.preventDefault();
        if (current === null || !current.expandable) {
          break;
        }
        if (collapsed.has(current.id)) {
          toggle(current.id);
        } else {
          step(1);
        }
        break;
      }
      case "ArrowLeft": {
        event.preventDefault();
        if (current === null) {
          break;
        }
        if (current.expandable && !collapsed.has(current.id)) {
          toggle(current.id);
          break;
        }
        const parent = outline.find((entry) => entry.layer.id === current.id)?.parent;
        if (parent !== undefined && parent !== null) {
          select(parent.id);
        }
        break;
      }
      case "Home": {
        event.preventDefault();
        const first = visible[0];
        if (first !== undefined) {
          select(first.id);
        }
        break;
      }
      case "End": {
        event.preventDefault();
        const last = visible.at(-1);
        if (last !== undefined) {
          select(last.id);
        }
        break;
      }
      case "Escape":
        if (activeLayerId !== null) {
          event.preventDefault();
          setActiveLayer(null);
        }
        break;
      default:
        break;
    }
  };

  return (
    <div
      className={cn(
        "flex flex-col",
        expanded ? "h-full min-h-0" : "shrink-0 border-b border-border",
      )}
    >
      <RailSection
        expanded={expanded}
        onSelect={onToggleExpanded}
        bordered={false}
        icon={<LayersIcon aria-hidden="true" className={RAIL_GLYPH} />}
        tooltipDisabled={summary.coverableLines === 0}
        tooltip={
          <div className="flex flex-col gap-0.5">
            <span className="tabular-nums">{summary.linePct}% covered by layers</span>
            <span className="tabular-nums text-background/70">
              {summary.coveredLines}/{summary.coverableLines} changed lines, {summary.coveredFiles}{" "}
              of {summary.coverableFiles} files
            </span>
          </div>
        }
        action={
          expanded && (activeLayerId !== null || onPage) ? (
            <Button
              variant="chrome"
              size="sm"
              className="shrink-0 text-sm text-text-muted"
              onClick={() => setActiveLayer(null)}
            >
              View all
            </Button>
          ) : undefined
        }
      >
        Layers
      </RailSection>
      {expanded && (
        <div
          ref={fit?.viewportRef}
          role="tree"
          aria-label="Layers"
          aria-activedescendant={currentId === null ? undefined : rowDomId(currentId)}
          tabIndex={0}
          onFocus={() => {
            if (selectedId === null && cursorId === null) {
              setCursorId(visible[0]?.id ?? null);
            }
          }}
          onBlur={() => setCursorId(null)}
          onKeyDown={onKeyDown}
          onClick={(event) => {
            const row = rowAtEvent(event.target);
            if (row === null) {
              return;
            }
            if (row.id === activeLayerId) {
              setActiveLayer(null);
              return;
            }
            select(row.id);
          }}
          className={cn("min-h-0 flex-1 overflow-y-auto pb-1", RAIL_LIST)}
        >
          <div ref={fit?.contentRef}>
            {visible.map((row) => (
              <TreeRow
                key={row.id}
                row={row}
                selected={row.id === selectedId}
                current={row.id === currentId}
                expanded={!collapsed.has(row.id)}
                onToggle={() => toggle(row.id)}
              />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
