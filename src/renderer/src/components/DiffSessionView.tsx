import { useMemo, type ReactElement } from "react";
import type { PatchFile } from "../../../shared/diff/patch";
import { NO_DISCARDS } from "../../../shared/comment-discard";
import { useDiffActions } from "@/components/DiffScreenActions";
import { DiffView } from "@/components/DiffView";
import { EMPTY_COMMENTS } from "@/components/DocumentWiring";
import { NO_COLLAPSED_FILES } from "@/lib/read-progress";
import { resolveExpandLoader } from "@/lib/diff/expand-context";
import { movedBlocksFor } from "@/lib/diff/moved-blocks";
import { selectActiveSlice, useReviewStore } from "@/stores/review";
import { useUiPrefsStore } from "@/stores/ui-prefs";

type SessionDiffViewProps = {
  files: PatchFile[];
  allFiles: PatchFile[];
};

export function SessionDiffView({ files, allFiles }: SessionDiffViewProps): ReactElement {
  const activeSessionId = useReviewStore((state) => state.activeSessionId);
  const repoPath = useReviewStore((state) => selectActiveSlice(state)?.repo.path ?? null);
  const selection = useReviewStore((state) => selectActiveSlice(state)?.selection ?? null);
  const selectedFilePath = useReviewStore(
    (state) => selectActiveSlice(state)?.selectedFilePath ?? null,
  );
  const scrollTop = useReviewStore((state) => selectActiveSlice(state)?.scrollTop ?? 0);
  const comments = useReviewStore((state) => selectActiveSlice(state)?.comments ?? EMPTY_COMMENTS);
  const activeLayerId = useReviewStore((state) => selectActiveSlice(state)?.activeLayerId ?? null);
  const activeCommentId = useReviewStore(
    (state) => selectActiveSlice(state)?.activeCommentId ?? null,
  );
  const pendingScroll = useReviewStore((state) => selectActiveSlice(state)?.pendingScroll ?? null);
  const frozen = useReviewStore(
    (state) => selectActiveSlice(state)?.reviewDiff?.kind === "frozenPatch",
  );
  const collapsedPaths = useReviewStore(
    (state) => selectActiveSlice(state)?.collapsedFiles ?? NO_COLLAPSED_FILES,
  );
  const discards = useReviewStore((state) => selectActiveSlice(state)?.discards ?? NO_DISCARDS);
  const diffStyle = useUiPrefsStore((state) => state.diffStyle);
  const actions = useDiffActions(activeSessionId);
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

  return (
    <DiffView
      files={files}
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
      movedBlocks={movedBlocksFor(allFiles)}
      onSetFileCollapsed={actions.onSetFileCollapsed}
      loadDiffFiles={loadDiffFiles}
      onScrollTop={actions.onScrollTop}
      onAddComment={actions.onAddComment}
      onEditComment={actions.onEditComment}
      onDiscardComment={actions.onDiscardComment}
      onSetCommentDiscard={actions.onSetCommentDiscard}
      onStepComment={actions.onStepComment}
      onClearActiveComment={actions.onClearActiveComment}
      onScrollServed={actions.onScrollServed}
      registerPlaceReader={actions.registerPlaceReader}
      onFollowMove={actions.onSelectReference}
    />
  );
}
