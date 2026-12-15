import { useMemo, useState, type ReactElement } from "react";
import { emptySoloReason } from "../../../shared/layers";
import { unplaceableComments } from "../../../shared/diff/comment-annotations";
import { ChapterIntro } from "@/components/DiffChapterIntro";
import { useDiffActions } from "@/components/DiffScreenActions";
import { DiffStatus, EmptySoloState } from "@/components/DiffScreenStates";
import { SessionDiffView } from "@/components/DiffSessionView";
import { EMPTY_COMMENTS } from "@/components/DocumentWiring";
import { UnplaceableComments } from "@/components/UnplaceableComments";
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable";
import { useFitToContent } from "@/lib/fit-panel";
import { selectActiveSlice, selectSoloedDiff, useReviewStore } from "@/stores/review";

export function DiffScreen(): ReactElement | null {
  const activeSessionId = useReviewStore((state) => state.activeSessionId);
  const diff = useReviewStore((state) => selectActiveSlice(state)?.diff ?? null);
  const selection = useReviewStore((state) => selectActiveSlice(state)?.selection ?? null);
  const comments = useReviewStore((state) => selectActiveSlice(state)?.comments ?? EMPTY_COMMENTS);
  const activeLayerId = useReviewStore((state) => selectActiveSlice(state)?.activeLayerId ?? null);
  const { layers: effLayers, activeLayer, files: visibleFiles } = useReviewStore(selectSoloedDiff);
  const narrowed = useReviewStore(
    (state) => (selectActiveSlice(state)?.reviewSubrange ?? null) !== null,
  );
  const setActiveLayer = useReviewStore((state) => state.setActiveLayer);
  const [layerIntroCollapsed, setLayerIntroCollapsed] = useState(false);
  const actions = useDiffActions(activeSessionId);

  const loadedFiles = diff !== null && diff.phase === "loaded" ? diff.files : null;
  // Against the full diff, so soloing a layer never reclassifies another file's comments.
  const unplaceable = useMemo(
    () => unplaceableComments(loadedFiles ?? [], comments),
    [loadedFiles, comments],
  );

  const introExpanded = diff?.phase === "loaded" && activeLayer !== null && !layerIntroCollapsed;
  const introFit = useFitToContent({ enabled: introExpanded, refitOn: activeLayerId });

  if (diff === null) {
    return null;
  }
  if (diff.phase !== "loaded") {
    return <DiffStatus diff={diff} selection={selection} />;
  }
  const unplaceableBar = (
    <UnplaceableComments
      comments={unplaceable}
      onDiscard={actions.onDiscardComment}
      narrowed={narrowed}
      onReset={actions.onResetReviewSubrange}
    />
  );
  // Keyed per session: CodeView keeps id-keyed state and ids are paths two repos share.
  const diffView = (
    <SessionDiffView key={activeSessionId} files={visibleFiles} allFiles={diff.files} />
  );
  const intro = {
    collapsed: layerIntroCollapsed,
    onToggleCollapsed: () => setLayerIntroCollapsed((value) => !value),
    fit: introFit.content,
  };
  if (activeLayer !== null && visibleFiles.length === 0) {
    return (
      <EmptySoloState
        reason={emptySoloReason(activeLayer, effLayers)}
        intro={<ChapterIntro {...intro} fill={false} />}
        unplaceableBar={unplaceableBar}
        onShowAll={() => setActiveLayer(null)}
      />
    );
  }
  return (
    <div className="flex h-full flex-col">
      {activeLayer !== null && !layerIntroCollapsed ? (
        <ResizablePanelGroup
          orientation="vertical"
          {...introFit.group}
          className="min-h-0 flex-1 bg-diff-surface"
        >
          <ResizablePanel
            id="intro"
            {...introFit.panel}
            defaultSize="50%"
            minSize="96px"
            groupResizeBehavior="preserve-pixel-size"
          >
            <ChapterIntro {...intro} fill={true} />
          </ResizablePanel>
          <ResizableHandle />
          <ResizablePanel id="diff" minSize="160px">
            <div className="flex h-full min-h-0 flex-col">
              {unplaceableBar}
              <div className="min-h-0 flex-1">{diffView}</div>
            </div>
          </ResizablePanel>
        </ResizablePanelGroup>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col bg-diff-surface">
          <ChapterIntro {...intro} fill={false} />
          {unplaceableBar}
          <div className="min-h-0 flex-1">{diffView}</div>
        </div>
      )}
    </div>
  );
}
