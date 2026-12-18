import { memo, useMemo, type ReactElement } from "react";
import { History, MapPinOff, MessageSquare } from "lucide-react";
import { countLabel } from "../../../shared/plural";
import {
  discardOf,
  NO_DISCARDS,
  tallyDiscards,
  type CommentDiscard,
  type CommentDiscards,
} from "../../../shared/comment-discard";
import type { PatchFile } from "../../../shared/diff/patch";
import { orderedComments, type CommentNavEntry } from "@/lib/diff/comment-navigation";
import { CopyAllCommentsPromptButton } from "@/components/CopyPromptButton";
import { FlatRuns } from "@/components/document/FlatRuns";
import { PostingStatus } from "@/components/PostingStatus";
import { postingStatusShown, usePostingView } from "@/lib/use-posting-view";
import { Elided } from "@/components/Elided";
import { FileTypeIcon } from "@/components/FileTypeIcon";
import { TooltipHint } from "@/components/ui/tooltip";
import { splitPath } from "@/lib/split-path";
import { commentMetaLabel } from "@/components/CommentMeta";
import { SeverityGlyph } from "@/components/StatusGlyph";
import { groupTitle } from "@/lib/summary";
import { CommentMarkGlyph, commentMarkLabel } from "@/components/CommentMark";
import { useScrollIntoViewById } from "@/lib/use-scroll-into-view";
import { flattenMarkdown } from "../../../shared/markdown";
import { commentLocation } from "../../../shared/line-span";
import { RAIL_GLYPH, RailCaption, RailRowButton, RailRowMeta } from "@/components/rail";
import { cn } from "@/lib/utils";
import {
  selectActiveSlice,
  useReviewStore,
  selectActiveFrozen,
  selectActiveComments,
} from "@/stores/review";

function rowDomId(commentId: string): string {
  return `comment-row-${commentId}`;
}

const COMMENT_INDENT_PX = 20;

function PlainBody({ body }: { body: string }): ReactElement {
  const runs = useMemo(() => flattenMarkdown(body), [body]);
  return <FlatRuns runs={runs} codeClassName="font-mono" />;
}

type FileGroup = { file: string; rows: CommentNavEntry[] };

function groupByFile(entries: readonly CommentNavEntry[]): FileGroup[] {
  const groups: FileGroup[] = [];
  for (const entry of entries) {
    const last = groups.at(-1);
    if (last !== undefined && last.file === entry.path) {
      last.rows.push(entry);
    } else {
      groups.push({ file: entry.path, rows: [entry] });
    }
  }
  return groups;
}

export function CommentsPanel(): ReactElement {
  const files = useReviewStore((state) => {
    const diff = selectActiveSlice(state)?.diff;
    return diff !== undefined && diff.phase === "loaded" ? diff.files : null;
  });
  const comments = useReviewStore(selectActiveComments);
  const discards = useReviewStore((state) => selectActiveSlice(state)?.discards ?? NO_DISCARDS);
  const tally = tallyDiscards(comments, discards);

  return (
    <aside
      aria-label="Comments"
      className="flex h-full min-w-0 flex-col border-l border-border bg-sidebar"
    >
      <div className="flex h-9 shrink-0 items-center gap-1.5 border-b border-border pr-1 pl-3 text-sm text-text-muted">
        <MessageSquare aria-hidden="true" className={RAIL_GLYPH} />
        <span className="min-w-0 flex-1 truncate">{commentsTitle(tally)}</span>
        {comments.length > 0 && <CopyAllCommentsPromptButton />}
      </div>
      <PostingLine />
      {comments.length === 0 ? (
        <p className="px-3 py-3 text-xs text-text-muted">No comments in this review.</p>
      ) : (
        files !== null && <CommentList files={files} />
      )}
    </aside>
  );
}

function PostingLine(): ReactElement | null {
  const view = usePostingView();
  if (view === null || !postingStatusShown(view)) {
    return null;
  }
  return (
    <div className="flex shrink-0 flex-col gap-1 border-b border-border px-3 py-2 text-xs leading-snug text-text-muted">
      <PostingStatus view={view} />
    </div>
  );
}

function commentsTitle(tally: ReturnType<typeof tallyDiscards>): string {
  if (tally.total === 0) {
    return "Comments";
  }
  return tally.open === tally.total
    ? countLabel(tally.total, "comment")
    : `${tally.open} of ${tally.total} open`;
}

function CommentList({ files }: { files: readonly PatchFile[] }): ReactElement {
  const comments = useReviewStore(selectActiveComments);
  const frozen = useReviewStore(selectActiveFrozen);
  const activeCommentId = useReviewStore(
    (state) => selectActiveSlice(state)?.activeCommentId ?? null,
  );
  const discards = useReviewStore((state) => selectActiveSlice(state)?.discards ?? NO_DISCARDS);
  const focusComment = useReviewStore((state) => state.focusComment);
  const onPullRequest = useReviewStore(
    (state) => selectActiveSlice(state)?.reviewOrigin?.pr != null,
  );
  const entries = useMemo(
    () => orderedComments(files, comments, frozen),
    [files, comments, frozen],
  );

  const { placed, stranded } = useMemo(
    () => ({
      placed: groupByFile(entries.filter((entry) => entry.status !== "unplaceable")),
      stranded: groupByFile(entries.filter((entry) => entry.status === "unplaceable")),
    }),
    [entries],
  );

  useScrollIntoViewById(
    activeCommentId === null ? null : rowDomId(activeCommentId),
    { block: "nearest" },
    [activeCommentId],
  );

  const rows = { activeCommentId, discards, onPullRequest, onFocus: focusComment };
  return (
    <div
      data-comments-panel
      tabIndex={-1}
      aria-label="Comment list"
      className="min-h-0 flex-1 overflow-y-auto pb-1 outline-none"
    >
      <ul>
        <CommentGroups groups={placed} {...rows} />
        {stranded.length > 0 && (
          <li>
            <RailCaption className="text-text-faint">
              <MapPinOff aria-hidden="true" className="size-3 shrink-0" />
              Not in this diff
            </RailCaption>
            <ul>
              <CommentGroups groups={stranded} {...rows} />
            </ul>
          </li>
        )}
      </ul>
    </div>
  );
}

type CommentGroupsProps = {
  groups: FileGroup[];
  activeCommentId: string | null;
  discards: CommentDiscards;
  onPullRequest: boolean;
  onFocus: (commentId: string) => void;
};

function CommentGroups({
  groups,
  activeCommentId,
  discards,
  onPullRequest,
  onFocus,
}: CommentGroupsProps): ReactElement[] {
  return groups.map((group) => (
    <li key={group.file}>
      <FileHeading path={group.file} />
      <ul>
        {group.rows.map((entry) => (
          <li key={entry.comment.id}>
            <CommentRow
              entry={entry}
              active={entry.comment.id === activeCommentId}
              discard={discardOf(discards, entry.comment)}
              onPullRequest={onPullRequest}
              // onFocus takes the id, so every memoised row gets the same stable prop.
              onFocus={onFocus}
            />
          </li>
        ))}
      </ul>
    </li>
  ));
}

function FileHeading({ path }: { path: string }): ReactElement {
  const { dir, name } = splitPath(path);
  // The 4px gap sits inside the sticky box (pt-1); a margin would let rows show through above it.
  return (
    <RailCaption className="sticky top-0 z-10 h-8 overflow-hidden bg-sidebar pt-1">
      <FileTypeIcon path={path} className={RAIL_GLYPH} />
      <TooltipHint content={dir === "" ? null : path} side="right" align="center">
        <span className="flex min-w-0 items-baseline gap-1.5">
          <span className="shrink-0 truncate text-sm font-medium text-foreground">{name}</span>
          {dir !== "" && <Elided text={dir} from="front" className="text-xs text-text-faint" />}
        </span>
      </TooltipHint>
    </RailCaption>
  );
}

type CommentRowProps = {
  entry: CommentNavEntry;
  active: boolean;
  discard: CommentDiscard | null;
  onPullRequest: boolean;
  onFocus: (commentId: string) => void;
};

const CommentRow = memo(function CommentRow({
  entry,
  active,
  discard,
  onPullRequest,
  onFocus,
}: CommentRowProps): ReactElement {
  const { comment, status } = entry;
  const meta = commentMetaLabel(comment);
  const markLabel = commentMarkLabel(discard, onPullRequest);
  const line = entry.line ?? comment.startLine;

  return (
    <RailRowButton
      id={rowDomId(comment.id)}
      onClick={() => onFocus(comment.id)}
      aria-current={active}
      selected={active}
      indent={COMMENT_INDENT_PX}
      className={cn("group gap-2", discard !== null && "opacity-55")}
    >
      {comment.severity !== undefined && (
        <SeverityGlyph severity={comment.severity} title={groupTitle(comment.severity)} />
      )}
      {discard !== null && <CommentMarkGlyph />}
      <TooltipHint
        side="right"
        align="center"
        content={
          <div className="flex min-w-0 flex-col gap-1">
            <span className="whitespace-pre-wrap">
              <PlainBody body={comment.body} />
            </span>
            {status !== "placed" && (
              <span className="text-background/70">
                {status === "outdated" ? "Outdated, " : "Not in this diff, "}
                <span className="break-all tabular-nums">{commentLocation(comment)}</span>
              </span>
            )}
            {meta !== null && <span className="text-background/70">{meta}</span>}
            {markLabel !== null && <span className="text-background/70">{markLabel}</span>}
          </div>
        }
      >
        <span className="min-w-0 flex-1 truncate text-sm">
          <PlainBody body={comment.body} />
        </span>
      </TooltipHint>
      {status === "outdated" ? (
        <History aria-hidden="true" className="size-3 shrink-0 text-warning" />
      ) : (
        <RailRowMeta>{line}</RailRowMeta>
      )}
    </RailRowButton>
  );
});
