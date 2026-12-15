import { useCallback, useMemo, useState, type ReactElement, type ReactNode } from "react";
import { assertNever } from "../../../shared/assert";
import type { DiffSelection } from "../../../shared/git";
import type { Comment, ReviewLayer } from "../../../shared/review";
import type { SessionId } from "../../../shared/session";
import { emptySoloReason, layerOutline } from "../../../shared/layers";
import { useFitToContent } from "@/lib/fit-panel";
import { figureFiles } from "@/lib/document-figures";
import { headSource } from "@/lib/head-files";
import type { ChapterLinks } from "@/lib/chapter-link";
import type { FindingLinks } from "@/lib/finding-link";
import { unplaceableComments } from "../../../shared/diff/comment-annotations";
import { isFullyRead, NO_COLLAPSED_FILES, NO_READ_FILES, tallyRead } from "@/lib/read-progress";
import { NO_DISCARDS } from "../../../shared/comment-discard";
import { resolveExpandLoader } from "@/lib/diff/expand-context";
import { movedBlocksFor, NO_MOVED_BLOCKS } from "@/lib/diff/moved-blocks";
import { DiffView } from "@/components/DiffView";
import { LayerIntro } from "@/components/LayerIntro";
import { UnplaceableComments } from "@/components/UnplaceableComments";
import { GitFailureText } from "@/components/GitFailureText";
import { Button } from "@/components/ui/button";
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable";
import { Skeleton } from "@/components/ui/skeleton";
import {
  selectActiveSlice,
  selectSoloedDiff,
  useReviewStore,
  type PlaceReader,
} from "@/stores/review";
import { useUiPrefsStore } from "@/stores/ui-prefs";

const EMPTY_COMMENTS: Comment[] = [];
const EMPTY_LAYERS: ReviewLayer[] = [];

function LoadingState(): ReactElement {
  return (
    <div aria-label="Loading diff" className="flex h-full flex-col gap-2 p-6" role="status">
      <Skeleton className="mb-2 h-7 w-72 bg-border" />
      <Skeleton className="h-4 w-2/3 bg-border" />
      <Skeleton className="h-4 w-full bg-border" />
      <Skeleton className="h-4 w-5/6 bg-border" />
      <Skeleton className="h-4 w-3/4 bg-border" />
      <Skeleton className="mt-6 mb-2 h-7 w-56 bg-border" />
      <Skeleton className="h-4 w-4/5 bg-border" />
      <Skeleton className="h-4 w-full bg-border" />
      <Skeleton className="h-4 w-2/3 bg-border" />
    </div>
  );
}

type TerminalStateProps = {
  title: string | null;
  message: ReactNode;
  withOpenAction: boolean;
};

function TerminalState({ title, message, withOpenAction }: TerminalStateProps): ReactElement {
  const openRepository = useReviewStore((state) => state.openRepository);

  return (
    <div className="flex h-full flex-col items-center justify-center gap-4">
      <div className="max-w-96 text-center">
        {title !== null && <h2 className="text-base">{title}</h2>}
        <p className="mt-1 text-sm text-text-muted">{message}</p>
      </div>
      {withOpenAction && (
        <Button variant="outline" onClick={() => void openRepository()}>
          Open repository
        </Button>
      )}
    </div>
  );
}

function useSessionBound<A extends unknown[]>(
  fn: (...args: [...A, SessionId]) => void,
  sessionId: SessionId | null,
): (...args: A) => void {
  return useCallback(
    (...args: A) => {
      if (sessionId !== null) {
        fn(...args, sessionId);
      }
    },
    [fn, sessionId],
  );
}

function emptyDiffMessage(selection: DiffSelection | null): ReactNode {
  if (selection === null) {
    return "Nothing to select in this repository.";
  }
  if (selection.kind === "branches") {
    return `No changes between ${selection.base} and ${selection.head}.`;
  }
  return "No changes.";
}

export function DiffScreen(): ReactElement | null {
  const activeSessionId = useReviewStore((state) => state.activeSessionId);
  const diff = useReviewStore((state) => selectActiveSlice(state)?.diff ?? null);
  const repoPath = useReviewStore((state) => selectActiveSlice(state)?.repo.path ?? null);
  const selection = useReviewStore((state) => selectActiveSlice(state)?.selection ?? null);
  const selectedFilePath = useReviewStore(
    (state) => selectActiveSlice(state)?.selectedFilePath ?? null,
  );
  const scrollTop = useReviewStore((state) => selectActiveSlice(state)?.scrollTop ?? 0);
  const comments = useReviewStore((state) => selectActiveSlice(state)?.comments ?? EMPTY_COMMENTS);
  const layers = useReviewStore((state) => selectActiveSlice(state)?.layers ?? EMPTY_LAYERS);
  const activeLayerId = useReviewStore((state) => selectActiveSlice(state)?.activeLayerId ?? null);
  const activeCommentId = useReviewStore(
    (state) => selectActiveSlice(state)?.activeCommentId ?? null,
  );
  const pendingScroll = useReviewStore((state) => selectActiveSlice(state)?.pendingScroll ?? null);
  const soloed = useReviewStore(selectSoloedDiff);
  const hasOverview = useReviewStore((state) => selectActiveSlice(state)?.overview != null);
  const pr = useReviewStore((state) => selectActiveSlice(state)?.reviewOrigin?.pr ?? null);
  const frozen = useReviewStore(
    (state) => selectActiveSlice(state)?.reviewDiff?.kind === "frozenPatch",
  );
  const reviewSubrange = useReviewStore(
    (state) => selectActiveSlice(state)?.reviewSubrange ?? null,
  );
  const reviewOrigin = useReviewStore((state) => selectActiveSlice(state)?.reviewOrigin ?? null);
  const readFiles = useReviewStore((state) => selectActiveSlice(state)?.readFiles ?? NO_READ_FILES);
  const collapsedPaths = useReviewStore(
    (state) => selectActiveSlice(state)?.collapsedFiles ?? NO_COLLAPSED_FILES,
  );
  const discards = useReviewStore((state) => selectActiveSlice(state)?.discards ?? NO_DISCARDS);
  const setLayerRead = useReviewStore((state) => state.setLayerRead);
  const setFileCollapsed = useReviewStore((state) => state.setFileCollapsed);
  const resetReviewSubrange = useReviewStore((state) => state.resetReviewSubrange);
  const diffStyle = useUiPrefsStore((state) => state.diffStyle);
  const setScrollTop = useReviewStore((state) => state.setScrollTop);
  const addComment = useReviewStore((state) => state.addComment);
  const editComment = useReviewStore((state) => state.editComment);
  const discardComment = useReviewStore((state) => state.discardComment);
  const setCommentDiscard = useReviewStore((state) => state.setCommentDiscard);
  const stepComment = useReviewStore((state) => state.stepComment);
  const clearActiveComment = useReviewStore((state) => state.clearActiveComment);
  const scrollServed = useReviewStore((state) => state.scrollServed);
  const setActiveLayer = useReviewStore((state) => state.setActiveLayer);
  const focusComment = useReviewStore((state) => state.focusComment);
  const stepLayer = useReviewStore((state) => state.stepLayer);
  const focusReference = useReviewStore((state) => state.focusReference);
  const registerPlaceReader = useReviewStore((state) => state.registerPlaceReader);
  const [layerIntroCollapsed, setLayerIntroCollapsed] = useState(false);

  const onScrollTop = useSessionBound(setScrollTop, activeSessionId);
  const onAddComment = useSessionBound(addComment, activeSessionId);
  const onEditComment = useSessionBound(editComment, activeSessionId);
  const onDiscardComment = useSessionBound(discardComment, activeSessionId);
  const onSetCommentDiscard = useSessionBound(setCommentDiscard, activeSessionId);
  const onStepComment = useSessionBound(stepComment, activeSessionId);
  const onClearActiveComment = useSessionBound(clearActiveComment, activeSessionId);
  const onScrollServed = useSessionBound(scrollServed, activeSessionId);
  const onSetFileCollapsed = useSessionBound(setFileCollapsed, activeSessionId);
  const onSelectReference = useSessionBound(focusReference, activeSessionId);
  const onRegisterPlaceReader = useCallback(
    (reader: PlaceReader): (() => void) =>
      activeSessionId === null ? () => {} : registerPlaceReader(activeSessionId, reader),
    [registerPlaceReader, activeSessionId],
  );
  const onResetReviewSubrange = useSessionBound(resetReviewSubrange, activeSessionId);

  const loadedFiles = diff !== null && diff.phase === "loaded" ? diff.files : null;
  const unplaceable = useMemo(
    () => unplaceableComments(loadedFiles ?? [], comments),
    [loadedFiles, comments],
  );
  const movedBlocks = loadedFiles === null ? NO_MOVED_BLOCKS : movedBlocksFor(loadedFiles);
  const { layers: effLayers, activeLayer, files: visibleFiles } = soloed;
  const outline = useMemo(() => layerOutline(layers), [layers]);
  const layerTally = useMemo(() => tallyRead(visibleFiles, readFiles), [visibleFiles, readFiles]);
  const visibleFilePaths = useMemo(() => visibleFiles.map((file) => file.path), [visibleFiles]);
  const figures = useMemo(() => figureFiles(diff, reviewSubrange !== null), [diff, reviewSubrange]);
  const chapters = useMemo(
    (): ChapterLinks => ({ layers, onOpen: setActiveLayer }),
    [layers, setActiveLayer],
  );
  const findings = useMemo(
    (): FindingLinks => ({ comments, onOpen: focusComment }),
    [comments, focusComment],
  );
  const head = useMemo(
    () =>
      headSource({
        frozen,
        repoPath,
        reviewedHead: reviewOrigin?.reviewedHead ?? null,
        head: reviewOrigin?.head ?? null,
      }),
    [frozen, repoPath, reviewOrigin],
  );
  const loadDiffFiles = useMemo(
    () =>
      resolveExpandLoader({
        frozen,
        repoPath,
        selection,
        fetch: window.reviewer?.getFileContents ?? null,
      }),
    [frozen, repoPath, selection],
  );

  const introExpanded = diff?.phase === "loaded" && activeLayer !== null && !layerIntroCollapsed;
  const introFit = useFitToContent({ enabled: introExpanded, refitOn: activeLayerId });

  if (diff === null) {
    return null;
  }
  switch (diff.phase) {
    case "idle":
      return null;
    case "loading":
      return (
        <div className="h-full bg-diff-surface">
          <LoadingState />
        </div>
      );
    case "failed":
      return (
        <div className="h-full bg-diff-surface">
          <TerminalState
            title="Diff unavailable"
            message={<GitFailureText failure={diff.failure} />}
            withOpenAction={true}
          />
        </div>
      );
    case "empty":
      return (
        <div className="h-full bg-diff-surface">
          <TerminalState
            title={null}
            message={emptyDiffMessage(selection)}
            withOpenAction={selection === null}
          />
        </div>
      );
    case "unreadable":
      return (
        <div className="h-full bg-diff-surface">
          <TerminalState
            title="Diff unavailable"
            message="The diff could not be parsed."
            withOpenAction={true}
          />
        </div>
      );
    case "loaded": {
      const layerFiles = visibleFiles;
      const unplaceableBar = (
        <UnplaceableComments
          comments={unplaceable}
          onDiscard={onDiscardComment}
          narrowed={reviewSubrange !== null}
          onReset={onResetReviewSubrange}
        />
      );
      const diffView = (
        <DiffView
          key={activeSessionId}
          files={layerFiles}
          comments={comments}
          frozen={frozen}
          selectedFilePath={selectedFilePath}
          diffStyle={diffStyle}
          restoreScrollTop={scrollTop}
          activeLayerId={activeLayerId}
          activeCommentId={activeCommentId}
          pendingScroll={pendingScroll}
          collapsedPaths={collapsedPaths}
          discards={discards}
          movedBlocks={movedBlocks}
          onSetFileCollapsed={onSetFileCollapsed}
          loadDiffFiles={loadDiffFiles}
          onScrollTop={onScrollTop}
          onAddComment={onAddComment}
          onEditComment={onEditComment}
          onDiscardComment={onDiscardComment}
          onSetCommentDiscard={onSetCommentDiscard}
          onStepComment={onStepComment}
          onClearActiveComment={onClearActiveComment}
          onScrollServed={onScrollServed}
          registerPlaceReader={onRegisterPlaceReader}
          onFollowMove={onSelectReference}
        />
      );
      const renderIntro = (fill: boolean): ReactElement | null => {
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
            figures={figures}
            head={head}
            chapters={chapters}
            findings={findings}
            onSelectReference={onSelectReference}
            github={pr}
            collapsed={layerIntroCollapsed}
            onToggleCollapsed={() => setLayerIntroCollapsed((value) => !value)}
            fill={fill}
            fit={introFit.content}
          />
        );
      };
      if (activeLayer !== null && visibleFiles.length === 0) {
        const reason = emptySoloReason(activeLayer, effLayers);
        return (
          <div className="flex h-full flex-col">
            <div className="flex min-h-0 flex-1 flex-col bg-diff-surface">
              {renderIntro(false)}
              {unplaceableBar}
              <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-4">
                <div className="max-w-96 text-center">
                  <h2 className="text-base">
                    {reason === "empty"
                      ? "Nothing to show for this layer"
                      : "Layer not in this diff"}
                  </h2>
                  <p className="mt-1 text-sm text-text-muted">
                    {reason === "empty"
                      ? "This layer points at no code."
                      : "This layer’s files are no longer in the current diff."}
                  </p>
                </div>
                <Button variant="outline" onClick={() => setActiveLayer(null)}>
                  Show all files
                </Button>
              </div>
            </div>
          </div>
        );
      }
      const resizableIntro = activeLayer !== null && !layerIntroCollapsed;
      return (
        <div className="flex h-full flex-col">
          {resizableIntro ? (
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
                {renderIntro(true)}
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
              {renderIntro(false)}
              {unplaceableBar}
              <div className="min-h-0 flex-1">{diffView}</div>
            </div>
          )}
        </div>
      );
    }
    default:
      return assertNever(diff);
  }
}
