import type { ReactElement } from "react";
import type { Comment, ReviewLayer } from "../../../shared/review";
import { CommentsPanel } from "@/components/CommentsPanel";
import { FileTreePanel } from "@/components/FileTreePanel";
import { LayerList } from "@/components/LayerList";
import { EditedSinceLine, LeftOutLine } from "@/components/LeftOutLine";
import { editedSinceAt, leftOutAt } from "@/lib/left-out";
import { PageRow } from "@/components/PageRow";
import { RailNote } from "@/components/rail";
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable";
import { emptySoloReason } from "../../../shared/layers";
import type { DiffState } from "@/lib/load-state";
import { useFitToContent, type FitToContent } from "@/lib/fit-panel";
import { selectActiveSlice, selectSoloedDiff, useReviewStore } from "@/stores/review";

const EMPTY_LAYERS: ReviewLayer[] = [];
const EMPTY_COMMENTS: Comment[] = [];

type ReviewRailProps = {
  diff: Extract<DiffState, { phase: "loaded" }>;
  layersExpanded: boolean;
  onToggleLayers: () => void;
  commentsExpanded: boolean;
  onToggleComments: () => void;
};

export function ReviewRail({
  diff,
  layersExpanded,
  onToggleLayers,
  commentsExpanded,
  onToggleComments,
}: ReviewRailProps): ReactElement {
  const layers = useReviewStore((state) => selectActiveSlice(state)?.layers ?? EMPTY_LAYERS);
  const comments = useReviewStore((state) => selectActiveSlice(state)?.comments ?? EMPTY_COMMENTS);
  const hasOverview = useReviewStore((state) => selectActiveSlice(state)?.overview != null);
  const leftOut = useReviewStore(
    (state) => selectActiveSlice(state)?.reviewOrigin?.leftOut ?? null,
  );
  const digest = useReviewStore((state) => selectActiveSlice(state)?.reviewOrigin?.digest ?? null);

  const layersFit = useFitToContent({
    enabled: layers.length > 0 && layersExpanded,
    refitOn: layers,
  });
  const commentsFit = useFitToContent({
    enabled: comments.length > 0 && commentsExpanded,
    refitOn: comments,
  });

  const tree = <RailTree loadId={diff.loadId} />;
  const layersList = (
    <LayerList
      expanded={layersExpanded}
      onToggleExpanded={onToggleLayers}
      fit={layersFit.content}
    />
  );
  const railLeftOut = leftOutAt("rail", leftOut, hasOverview);
  const railEdited = editedSinceAt("rail", digest, hasOverview);
  const headShown = hasOverview || railLeftOut !== null || railEdited;
  const renderComments = (fill: boolean): ReactElement | null => (
    <CommentsPanel
      expanded={commentsExpanded}
      onToggleExpanded={onToggleComments}
      fill={fill}
      {...(fill ? { fit: commentsFit.content } : {})}
    />
  );
  const restStack =
    comments.length > 0 && commentsExpanded ? (
      <ResizablePanelGroup orientation="vertical" {...commentsFit.group} className="min-h-0 flex-1">
        <ResizablePanel
          id="comments"
          {...commentsFit.panel}
          defaultSize="240px"
          minSize="72px"
          groupResizeBehavior="preserve-pixel-size"
        >
          {renderComments(true)}
        </ResizablePanel>
        <ResizableHandle />
        <ResizablePanel id="tree" minSize="120px">
          <div className="flex h-full min-h-0 flex-col">{tree}</div>
        </ResizablePanel>
      </ResizablePanelGroup>
    ) : (
      <div className="flex min-h-0 flex-1 flex-col">
        {renderComments(false)}
        {tree}
      </div>
    );
  const stack =
    layers.length === 0 ? (
      restStack
    ) : (
      <LayersStack expanded={layersExpanded} fit={layersFit} list={layersList} rest={restStack} />
    );
  if (!headShown) {
    return stack;
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <RailHead hasOverview={hasOverview} leftOut={railLeftOut} edited={railEdited} />
      {stack}
    </div>
  );
}

type RailHeadProps = {
  hasOverview: boolean;
  leftOut: ReturnType<typeof leftOutAt>;
  edited: boolean;
};

type LayersStackProps = {
  expanded: boolean;
  fit: FitToContent;
  list: ReactElement;
  rest: ReactElement;
};

function RailTree({ loadId }: { loadId: number }): ReactElement {
  const soloed = useReviewStore(selectSoloedDiff);
  const activeSessionId = useReviewStore((state) => state.activeSessionId);
  const activeLayerId = useReviewStore((state) => selectActiveSlice(state)?.activeLayerId ?? null);
  const { layers: effLayers, activeLayer, files: treeFiles } = soloed;
  if (activeLayer !== null && treeFiles.length === 0) {
    return (
      <RailNote>
        {emptySoloReason(activeLayer, effLayers) === "empty"
          ? "This layer has no changes of its own."
          : "This layer’s files are no longer in the current diff."}
      </RailNote>
    );
  }
  return <FileTreePanel key={`${activeSessionId}:${loadId}:${activeLayerId ?? ""}`} />;
}

function RailHead({ hasOverview, leftOut, edited }: RailHeadProps): ReactElement {
  const surface = useReviewStore((state) => selectActiveSlice(state)?.surface ?? "diff");
  const openPage = useReviewStore((state) => state.openPage);
  if (hasOverview) {
    return (
      <>
        <PageRow
          page="summary"
          selected={surface === "summary"}
          onOpen={() => openPage("summary")}
        />
        <PageRow page="guide" selected={surface === "guide"} onOpen={() => openPage("guide")} />
      </>
    );
  }
  return (
    <>
      {leftOut !== null && <LeftOutLine leftOut={leftOut} place="rail" />}
      {edited && <EditedSinceLine place="rail" />}
    </>
  );
}

function LayersStack({ expanded, fit, list, rest }: LayersStackProps): ReactElement {
  if (!expanded) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        {list}
        {rest}
      </div>
    );
  }
  return (
    <ResizablePanelGroup orientation="vertical" {...fit.group} className="min-h-0 flex-1">
      <ResizablePanel
        id="layers"
        {...fit.panel}
        defaultSize="50%"
        minSize="64px"
        groupResizeBehavior="preserve-pixel-size"
      >
        {list}
      </ResizablePanel>
      <ResizableHandle />
      <ResizablePanel id="rest" minSize="120px">
        <div className="flex h-full min-h-0 flex-col">{rest}</div>
      </ResizablePanel>
    </ResizablePanelGroup>
  );
}
