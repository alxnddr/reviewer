import { useMemo, type ReactElement } from "react";
import { layerOutline } from "../../../shared/layers";
import { useDiffActions } from "@/components/DiffScreenActions";
import { EMPTY_LAYERS, useDocumentWiring } from "@/components/DocumentWiring";
import { LayerIntro } from "@/components/LayerIntro";
import type { FitToContentRefs } from "@/lib/fit-panel";
import { isFullyRead, NO_READ_FILES, tallyRead } from "@/lib/read-progress";
import { selectActiveSlice, selectSoloedDiff, useReviewStore } from "@/stores/review";

type ChapterIntroProps = {
  fill: boolean;
  collapsed: boolean;
  onToggleCollapsed: () => void;
  fit: FitToContentRefs;
};

export function ChapterIntro({
  fill,
  collapsed,
  onToggleCollapsed,
  fit,
}: ChapterIntroProps): ReactElement | null {
  const activeSessionId = useReviewStore((state) => state.activeSessionId);
  const layers = useReviewStore((state) => selectActiveSlice(state)?.layers ?? EMPTY_LAYERS);
  const { layers: effLayers, activeLayer, files: visibleFiles } = useReviewStore(selectSoloedDiff);
  const hasOverview = useReviewStore((state) => selectActiveSlice(state)?.overview != null);
  const pr = useReviewStore((state) => selectActiveSlice(state)?.reviewOrigin?.pr ?? null);
  const readFiles = useReviewStore((state) => selectActiveSlice(state)?.readFiles ?? NO_READ_FILES);
  const setLayerRead = useReviewStore((state) => state.setLayerRead);
  const stepLayer = useReviewStore((state) => state.stepLayer);
  const { onSelectReference } = useDiffActions(activeSessionId);
  const wiring = useDocumentWiring();
  const outline = useMemo(() => layerOutline(layers), [layers]);
  const layerTally = useMemo(() => tallyRead(visibleFiles, readFiles), [visibleFiles, readFiles]);
  const visibleFilePaths = useMemo(() => visibleFiles.map((file) => file.path), [visibleFiles]);

  if (activeLayer === null) {
    return null;
  }
  const entry = outline.find((candidate) => candidate.layer.id === activeLayer.id) ?? null;
  const index = effLayers.findIndex((layer) => layer.id === activeLayer.id);
  return (
    <LayerIntro
      layer={activeLayer}
      ordinal={entry?.ordinal ?? null}
      hasPrev={index > 0 || (hasOverview && index === 0)}
      hasNext={index >= 0 && index < effLayers.length - 1}
      onStepLayer={stepLayer}
      readTally={layerTally}
      onToggleRead={() => setLayerRead(activeLayer.id, !isFullyRead(layerTally))}
      filePaths={visibleFilePaths}
      figures={wiring.figures}
      head={wiring.head}
      chapters={wiring.chapters}
      findings={wiring.findings}
      onSelectReference={onSelectReference}
      github={pr}
      collapsed={collapsed}
      onToggleCollapsed={onToggleCollapsed}
      fill={fill}
      fit={fit}
    />
  );
}
