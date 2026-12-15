import { useMemo, useRef, type ReactElement } from "react";
import { CodeView, type CodeViewHandle } from "@pierre/diffs/react";
import type { CodeViewDiffItem, FileDiffContentsLoader } from "@pierre/diffs";
import type { CommentProse, ReviewAnchor } from "../../../shared/review";
import { CommentNavIndicator } from "@/components/CommentNavIndicator";
import { DiffSearch } from "@/components/DiffSearch";
import { useCommentSlots } from "@/components/diff/DiffCommentSlots";
import {
  renderHeaderMetadata,
  renderHeaderPrefix,
  useHeaderFilenameSuffix,
} from "@/components/diff/DiffFileHeader";
import { useGutterUtility } from "@/components/diff/DiffGutterAdd";
import { useDiffSearch } from "@/lib/diff/use-diff-search";
import { indexOfComment, navigableEntries, orderedComments } from "@/lib/diff/comment-navigation";
import {
  buildDiffItems,
  reuseUnchangedItems,
  type CommentUiState,
  type DiffSlot,
} from "../../../shared/diff/comment-annotations";
import type { MovedBlock } from "../../../shared/diff/moved";
import type { ReferenceSpan } from "../../../shared/markdown";
import type { CommentDiscard, CommentDiscards } from "../../../shared/comment-discard";
import type { PatchFile } from "../../../shared/diff/patch";
import { useDiffOptions } from "@/lib/diff/use-diff-options";
import { useDiffScroll } from "@/lib/diff/use-diff-scroll";
import type { LivePosition } from "@/lib/history";
import type { PendingScroll } from "@/lib/scroll";
import type { DiffStyle } from "@/stores/ui-prefs";
import type { Comment } from "../../../shared/review";

type DiffViewProps = {
  files: PatchFile[];
  comments: Comment[];
  frozen: boolean;
  selectedFilePath: string | null;
  diffStyle: DiffStyle;
  restoreScrollTop: number;
  activeLayerId: string | null;
  activeCommentId: string | null;
  pendingScroll: PendingScroll | null;
  discards: CommentDiscards;
  collapsedPaths: ReadonlySet<string>;
  movedBlocks: readonly MovedBlock[];
  onSetFileCollapsed: (path: string, collapsed: boolean) => void;
  loadDiffFiles: FileDiffContentsLoader | null;
  onScrollTop: (scrollTop: number) => void;
  onAddComment: (anchor: ReviewAnchor, body: string) => void;
  onEditComment: (commentId: string, field: CommentProse, text: string) => void;
  onDiscardComment: (commentId: string) => void;
  onSetCommentDiscard: (commentId: string, discard: CommentDiscard | null) => void;
  onStepComment: (direction: 1 | -1) => void;
  onClearActiveComment: () => void;
  onScrollServed: (pending: PendingScroll) => void;
  registerPlaceReader: (reader: () => LivePosition) => () => void;
  onFollowMove: (path: string, span: ReferenceSpan) => void;
};

type DiffItemsInput = {
  files: PatchFile[];
  comments: Comment[];
  slots: CommentUiState;
  frozen: boolean;
  diffStyle: DiffStyle;
  collapsedPaths: ReadonlySet<string>;
  discards: CommentDiscards;
  movedBlocks: readonly MovedBlock[];
};

function useDiffItems(input: DiffItemsInput): readonly CodeViewDiffItem<DiffSlot>[] {
  const { files, comments, slots, frozen, diffStyle, collapsedPaths, discards, movedBlocks } =
    input;
  const { editing, draft } = slots;
  const lastItems = useRef<readonly CodeViewDiffItem<DiffSlot>[]>([]);
  return useMemo(() => {
    const next = reuseUnchangedItems(
      lastItems.current,
      buildDiffItems(
        files,
        comments,
        { editing, draft },
        frozen,
        diffStyle,
        collapsedPaths,
        discards,
        movedBlocks,
      ),
    );
    lastItems.current = next;
    return next;
  }, [files, comments, editing, draft, frozen, diffStyle, collapsedPaths, discards, movedBlocks]);
}

// Pierre's scroll container has no tabindex; made focusable so PgDn and the arrows scroll the diff.
function prepareSurface(node: HTMLDivElement | null): void {
  if (node === null) {
    return;
  }
  node.tabIndex = 0;
  node.setAttribute("role", "region");
  node.setAttribute("aria-label", "Diff");
}

export function DiffView({
  files,
  comments,
  frozen,
  selectedFilePath,
  diffStyle,
  restoreScrollTop,
  activeLayerId,
  activeCommentId,
  pendingScroll,
  collapsedPaths,
  discards,
  movedBlocks,
  onSetFileCollapsed,
  loadDiffFiles,
  onScrollTop,
  onAddComment,
  onEditComment,
  onDiscardComment,
  onSetCommentDiscard,
  onStepComment,
  onClearActiveComment,
  onScrollServed,
  registerPlaceReader,
  onFollowMove,
}: DiffViewProps): ReactElement {
  const handleRef = useRef<CodeViewHandle<DiffSlot>>(null);
  const { editing, draft, openDraft, renderAnnotation } = useCommentSlots({
    onAddComment,
    onEditComment,
    onDiscardComment,
    onSetCommentDiscard,
    onFollowMove,
  });

  const search = useDiffSearch(handleRef, files, collapsedPaths, onSetFileCollapsed);

  const items = useDiffItems({
    files,
    comments,
    slots: { editing, draft },
    frozen,
    diffStyle,
    collapsedPaths,
    discards,
    movedBlocks,
  });

  const entries = useMemo(
    () => orderedComments(files, comments, frozen),
    [files, comments, frozen],
  );

  const navEntries = useMemo(() => navigableEntries(entries), [entries]);
  const navIndex = activeCommentId === null ? -1 : indexOfComment(navEntries, activeCommentId);
  const navActive = navIndex >= 0 ? (navEntries[navIndex] ?? null) : null;

  const options = useDiffOptions(diffStyle, loadDiffFiles);
  const renderHeaderFilenameSuffix = useHeaderFilenameSuffix(files);
  const renderGutterUtility = useGutterUtility(handleRef, openDraft);

  const { scrollToComment, onScroll } = useDiffScroll(handleRef, {
    restoreScrollTop,
    selectedFilePath,
    pendingScroll,
    activeLayerId,
    entries,
    onScrollTop,
    onScrollServed,
    registerPlaceReader,
  });

  return (
    <div className="relative h-full">
      {navActive !== null && (
        <div className="pointer-events-none absolute inset-x-0 bottom-3 z-20 flex justify-center">
          <CommentNavIndicator
            position={navIndex + 1}
            count={navEntries.length}
            onPrevious={() => onStepComment(-1)}
            onNext={() => onStepComment(1)}
            onRecenter={() => scrollToComment(navActive)}
            onClose={onClearActiveComment}
          />
        </div>
      )}
      {search.open && <DiffSearch search={search} />}
      {/* Every render prop is passed by name: Pierre memoises its portal host on a shallow compare. */}
      <CodeView
        ref={handleRef}
        containerRef={prepareSurface}
        items={items}
        options={options}
        onScroll={onScroll}
        className="h-full overflow-y-auto outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        renderHeaderPrefix={renderHeaderPrefix}
        renderHeaderFilenameSuffix={renderHeaderFilenameSuffix}
        renderHeaderMetadata={renderHeaderMetadata}
        renderAnnotation={renderAnnotation}
        renderGutterUtility={renderGutterUtility}
      />
    </div>
  );
}
