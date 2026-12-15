import { useEffect, useMemo, useState, type KeyboardEvent, type ReactElement } from "react";
import { Layers as LayersIcon } from "lucide-react";
import type { ReviewLayer } from "../../../shared/review";
import type { PatchFile } from "../../../shared/diff/patch";
import type { FitToContentRefs } from "@/lib/fit-panel";
import { layerOutline, type LayerOutlineEntry } from "../../../shared/layers";
import { coverageFor } from "@/lib/soloed-diff";
import { NO_READ_FILES } from "@/lib/read-progress";
import { useScrollIntoViewById } from "@/lib/use-scroll-into-view";
import { RAIL_GLYPH, RAIL_LIST, RailSection } from "@/components/rail";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { selectActiveSlice, useReviewStore } from "@/stores/review";
import { rowDomId, TreeRow } from "@/components/LayerTreeRow";
import {
  buildLayerRows,
  layerTallies,
  outdatedLayerIds,
  steppedRow,
  type LayerRow,
} from "@/lib/layer-rows";
import { isDocument } from "@/stores/review/slice";

const EMPTY_LAYERS: ReviewLayer[] = [];

const EMPTY_FILES: PatchFile[] = [];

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
  const setActiveLayer = useReviewStore((state) => state.setActiveLayer);
  const files = useLoadedFiles();
  const summary = useMemo(() => coverageFor(files, layers), [files, layers]);
  const outline = useMemo(() => layerOutline(layers), [layers]);
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());
  const rows = useLayerRows({
    layers,
    files,
    outline,
    collapsed,
    activeLayerId,
    uncovered: layers.length === 0 ? null : summary.uncoveredLayer,
  });
  const [cursorId, setCursorId] = useState<string | null>(null);
  const currentId = activeLayerId ?? cursorId;

  useEffect(() => {
    setCollapsed((current) => expandedTo(current, outline, activeLayerId));
  }, [activeLayerId, outline]);

  useScrollIntoViewById(
    activeLayerId === null ? null : rowDomId(activeLayerId),
    { block: "nearest" },
    [activeLayerId, rows],
  );

  if (layers.length === 0) {
    return null;
  }

  const visible = rows.filter((row) => !row.hidden);
  const toggle = (id: string): void => setCollapsed((current) => toggled(current, id));
  const onKeyDown = treeKeyHandler({
    rows,
    visible,
    outline,
    currentId,
    collapsed,
    toggle,
    select: (id) => setActiveLayer(id),
    clear: activeLayerId === null ? null : () => setActiveLayer(null),
  });

  return (
    <div
      className={cn(
        "flex flex-col",
        expanded ? "h-full min-h-0" : "shrink-0 border-b border-border",
      )}
    >
      <LayersHeader
        expanded={expanded}
        summary={summary}
        canClear={activeLayerId !== null}
        onToggleExpanded={onToggleExpanded}
      />
      {expanded && (
        <div
          ref={fit?.viewportRef}
          role="tree"
          aria-label="Layers"
          aria-activedescendant={currentId === null ? undefined : rowDomId(currentId)}
          tabIndex={0}
          onFocus={() => {
            if (activeLayerId === null && cursorId === null) {
              setCursorId(visible[0]?.id ?? null);
            }
          }}
          onBlur={() => setCursorId(null)}
          onKeyDown={onKeyDown}
          // Rows have no click handler: the tree delegates, so solo and clear-on-second-click have one owner.
          onClick={(event) => {
            const row = rowAtEvent(rows, event.target);
            if (row === null) {
              return;
            }
            setActiveLayer(row.id === activeLayerId ? null : row.id);
          }}
          className={cn("min-h-0 flex-1 overflow-y-auto pb-1", RAIL_LIST)}
        >
          <div ref={fit?.contentRef}>
            {visible.map((row) => (
              <TreeRow
                key={row.id}
                row={row}
                selected={row.id === activeLayerId}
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

type LayerRowsArgs = {
  layers: ReviewLayer[];
  files: PatchFile[];
  outline: LayerOutlineEntry[];
  collapsed: ReadonlySet<string>;
  activeLayerId: string | null;
  uncovered: ReviewLayer | null;
};

type TreeKeys = {
  rows: readonly LayerRow[];
  visible: readonly LayerRow[];
  outline: readonly LayerOutlineEntry[];
  currentId: string | null;
  collapsed: ReadonlySet<string>;
  toggle: (id: string) => void;
  select: (id: string) => void;
  clear: (() => void) | null;
};

type LayersHeaderProps = {
  expanded: boolean;
  summary: ReturnType<typeof coverageFor>;
  canClear: boolean;
  onToggleExpanded: () => void;
};

function useLoadedFiles(): PatchFile[] {
  return useReviewStore((state) => {
    const diff = selectActiveSlice(state)?.diff;
    return diff !== undefined && diff.phase === "loaded" ? diff.files : EMPTY_FILES;
  });
}

function useLayerRows({
  layers,
  files,
  outline,
  collapsed,
  activeLayerId,
  uncovered,
}: LayerRowsArgs): LayerRow[] {
  const frozen = useReviewStore(
    (state) => selectActiveSlice(state)?.reviewDiff?.kind === "frozenPatch",
  );
  const readFiles = useReviewStore((state) => selectActiveSlice(state)?.readFiles ?? NO_READ_FILES);
  const outdatedIds = useMemo(
    () => outdatedLayerIds(layers, files, frozen),
    [layers, files, frozen],
  );
  const tallies = useMemo(
    () => layerTallies({ files, layers, uncovered, readFiles }),
    [layers, files, readFiles, uncovered],
  );
  return useMemo(
    () => buildLayerRows({ outline, collapsed, outdatedIds, uncovered, activeLayerId, tallies }),
    [outline, collapsed, outdatedIds, uncovered, activeLayerId, tallies],
  );
}

function expandedTo(
  current: ReadonlySet<string>,
  outline: readonly LayerOutlineEntry[],
  activeLayerId: string | null,
): ReadonlySet<string> {
  const entry = outline.find((candidate) => candidate.layer.id === activeLayerId);
  if (entry === undefined || !entry.ancestors.some((ancestor) => current.has(ancestor.id))) {
    return current;
  }
  const next = new Set(current);
  for (const ancestor of entry.ancestors) {
    next.delete(ancestor.id);
  }
  return next;
}

function toggled(current: ReadonlySet<string>, id: string): ReadonlySet<string> {
  const next = new Set(current);
  if (!next.delete(id)) {
    next.add(id);
  }
  return next;
}

function rowAtEvent(rows: readonly LayerRow[], target: EventTarget | null): LayerRow | null {
  if (!(target instanceof HTMLElement)) {
    return null;
  }
  const element = target.closest("[data-row-id]");
  if (!(element instanceof HTMLElement)) {
    return null;
  }
  return rows.find((row) => row.id === element.dataset["rowId"]) ?? null;
}

function treeKeyHandler(keys: TreeKeys): (event: KeyboardEvent<HTMLDivElement>) => void {
  const { rows, visible, outline, currentId, collapsed, toggle, select, clear } = keys;
  const step = (direction: 1 | -1): void => {
    const target = steppedRow(visible, currentId, direction);
    if (target !== undefined) {
      select(target.id);
    }
  };
  const selectRow = (row: LayerRow | undefined): void => {
    if (row !== undefined) {
      select(row.id);
    }
  };
  const right = (current: LayerRow): void => {
    if (!current.expandable) {
      return;
    }
    if (collapsed.has(current.id)) {
      toggle(current.id);
    } else {
      step(1);
    }
  };
  const left = (current: LayerRow): void => {
    if (current.expandable && !collapsed.has(current.id)) {
      toggle(current.id);
      return;
    }
    const parent = outline.find((entry) => entry.layer.id === current.id)?.parent;
    if (parent !== undefined && parent !== null) {
      select(parent.id);
    }
  };
  return (event) => {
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
      case "ArrowRight":
        event.preventDefault();
        if (current !== null) {
          right(current);
        }
        break;
      case "ArrowLeft":
        event.preventDefault();
        if (current !== null) {
          left(current);
        }
        break;
      case "Home":
        event.preventDefault();
        selectRow(visible[0]);
        break;
      case "End":
        event.preventDefault();
        selectRow(visible.at(-1));
        break;
      case "Escape":
        if (clear !== null) {
          event.preventDefault();
          clear();
        }
        break;
      default:
        break;
    }
  };
}

function LayersHeader({
  expanded,
  summary,
  canClear,
  onToggleExpanded,
}: LayersHeaderProps): ReactElement {
  const onPage = useReviewStore((state) => isDocument(selectActiveSlice(state)?.surface ?? "diff"));
  const setActiveLayer = useReviewStore((state) => state.setActiveLayer);
  const clearable = canClear || onPage;
  return (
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
            {summary.coveredLines}/{summary.coverableLines} changed lines, {summary.coveredFiles} of{" "}
            {summary.coverableFiles} files
          </span>
        </div>
      }
      action={
        expanded && clearable ? (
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
  );
}
