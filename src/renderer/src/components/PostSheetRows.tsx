import { useLayoutEffect, useRef, useState, type ReactElement } from "react";
import { ExternalLink, Send } from "lucide-react";
import { postableComment } from "../../../shared/postable-comment";
import { pullRequestLabel } from "../../../shared/pull-request";
import { commentLocation } from "../../../shared/line-span";
import { Button } from "@/components/ui/button";
import { TooltipHint } from "@/components/ui/tooltip";
import { CommentMarkGlyph } from "@/components/CommentMark";
import { postableNow } from "@/components/CommentPostableText";
import { ConversationLine } from "@/components/CommentConversation";
import { WithSettingsLink } from "@/components/GitHubSettingsLink";
import { Markdown } from "@/components/Markdown";
import { OUTSIDE_GITHUB_DIFF_HINT, OUTSIDE_GITHUB_DIFF_NOTE } from "@/lib/github-links";
import { cardNoteText, editedSincePostedHint } from "@/lib/github-posting";
import { type PostSheetRow } from "@/lib/github-post-sheet";
import { type PostSheetGroup } from "@/lib/github-post-sheet";
import { type PostSheetAction } from "@/lib/github-post-sheet";
import { rowsIn } from "@/lib/github-post-sheet";
import { conversationNote } from "@/lib/github-post-sheet";
import { openPostedCommentOnGitHub } from "@/lib/open-on-github";
import { cn } from "@/lib/utils";
import { useReviewStore } from "@/stores/review";
import type { PostingView } from "@/lib/use-posting-view";

const GROUP_TITLES: { [Group in PostSheetGroup]: string } = {
  ready: "Ready",
  heldBack: "Held back",
  onGitHub: "On GitHub",
  cannotPost: "Can't post",
};

export const GROUP_ORDER: readonly PostSheetGroup[] = [
  "ready",
  "heldBack",
  "onGitHub",
  "cannotPost",
];

type SheetGroupProps = { group: PostSheetGroup; view: PostingView; onClose: () => void };

export function SheetGroup({ group, view, onClose }: SheetGroupProps): ReactElement | null {
  const rows = rowsIn(view.sheet.rows, group);
  if (rows.length === 0) {
    return null;
  }
  return (
    <section aria-label={GROUP_TITLES[group]} className="pt-3 pb-1">
      <h3 className="flex items-center gap-1.5 text-xs text-text-muted">
        {GROUP_TITLES[group]}
        <span className="text-text-faint tabular-nums">{rows.length}</span>
      </h3>
      <ul className="divide-y divide-border">
        {rows.map((row) => (
          <SheetRow key={row.comment.id} row={row} view={view} onClose={onClose} />
        ))}
      </ul>
    </section>
  );
}

type SheetRowProps = { row: PostSheetRow; view: PostingView; onClose: () => void };

function SheetRow({ row, view, onClose }: SheetRowProps): ReactElement {
  const { comment } = row;
  const focusComment = useReviewStore((state) => state.focusComment);
  const location = commentLocation(comment);
  const text = postableComment(comment, postableNow().options) ?? "";
  return (
    <li className="flex flex-col gap-1 py-2.5">
      <div className="flex min-h-6 items-center gap-2">
        <TooltipHint content="Show this comment in the diff" side="top" align="start">
          <button
            type="button"
            className="min-w-0 truncate rounded-sm font-mono text-xs text-text-muted outline-none hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring"
            onClick={() => {
              onClose();
              focusComment(comment.id, view.sessionId);
            }}
          >
            {location}
          </button>
        </TooltipHint>
        <span className="ml-auto flex shrink-0 items-center gap-1">
          <RowState row={row} view={view} />
          {row.actions.map((action) => (
            <RowAction key={action} action={action} commentId={row.comment.id} view={view} />
          ))}
        </span>
      </div>
      <ClampedText text={text} dimmed={row.group === "heldBack" || row.group === "cannotPost"} />
      <RowNotes row={row} view={view} onClose={onClose} />
    </li>
  );
}

function RowState({ row, view }: { row: PostSheetRow; view: PostingView }): ReactElement | null {
  switch (row.group) {
    case "ready":
      return null;
    case "heldBack":
      return (
        <span className="mr-1 flex items-center gap-1 text-xs text-text-muted">
          <CommentMarkGlyph />
          Discarded
        </span>
      );
    case "onGitHub": {
      const where = pullRequestLabel(view.pr);
      const word = row.state === "pending" ? "Pending" : "Submitted";
      return (
        <>
          {row.edited && (
            <TooltipHint
              content={editedSincePostedHint(row.state, row.actions.includes("removeDraft"))}
              side="top"
              align="end"
            >
              <span tabIndex={0} className="mr-1 cursor-default text-xs text-warning">
                Edited since posted
              </span>
            </TooltipHint>
          )}
          {row.url === null ? (
            <span className="mr-1 text-xs text-text-muted">{word}</span>
          ) : (
            <TooltipHint content={`Open the comment on ${where}`} side="top" align="end">
              <button
                type="button"
                className="mr-1 inline-flex items-center gap-1 rounded-sm text-xs text-text-muted underline decoration-current/40 underline-offset-2 outline-none hover:text-foreground hover:decoration-current focus-visible:ring-2 focus-visible:ring-ring"
                onClick={() => {
                  if (row.url !== null) {
                    openPostedCommentOnGitHub(row.url);
                  }
                }}
              >
                {word}
                <ExternalLink aria-hidden="true" className="size-3" />
              </button>
            </TooltipHint>
          )}
        </>
      );
    }
    case "cannotPost":
      return (
        <TooltipHint content={OUTSIDE_GITHUB_DIFF_HINT} side="top" align="end">
          <span tabIndex={0} className="mr-1 cursor-default text-xs text-text-faint">
            {OUTSIDE_GITHUB_DIFF_NOTE}
          </span>
        </TooltipHint>
      );
  }
}

type RowActionProps = { action: PostSheetAction; commentId: string; view: PostingView };

function RowAction({ action, commentId, view }: RowActionProps): ReactElement {
  const setCommentDiscard = useReviewStore((state) => state.setCommentDiscard);
  const postComments = useReviewStore((state) => state.postComments);
  const removePendingComment = useReviewStore((state) => state.removePendingComment);
  const { sessionId, reader } = view;
  const busy = view.posting.busy;
  switch (action) {
    case "holdBack":
      return (
        <TooltipHint content="Discard it, so it is not posted" side="top" align="end">
          <Button
            variant="ghost"
            size="xs"
            onClick={() => setCommentDiscard(commentId, { note: null }, sessionId)}
          >
            Hold back
          </Button>
        </TooltipHint>
      );
    case "include":
      return (
        <TooltipHint content="Restore it, so it is posted with the rest" side="top" align="end">
          <Button
            variant="ghost"
            size="xs"
            onClick={() => setCommentDiscard(commentId, null, sessionId)}
          >
            Include
          </Button>
        </TooltipHint>
      );
    case "post":
      return (
        <Button
          variant="ghost"
          size="xs"
          className="text-foreground"
          disabled={busy}
          aria-label={`Post this comment to ${pullRequestLabel(view.pr)} as a pending draft`}
          onClick={() => void postComments([commentId], reader, { sessionId })}
        >
          <Send />
          Post
        </Button>
      );
    case "removeDraft":
      return (
        <Button
          variant="ghost"
          size="xs"
          disabled={busy}
          aria-label="Remove the draft from GitHub"
          onClick={() => void removePendingComment(commentId, reader, sessionId)}
        >
          Remove draft
        </Button>
      );
  }
}

function RowNotes({ row, view, onClose }: SheetRowProps): ReactElement | null {
  const conversation =
    row.group === "ready" || row.group === "heldBack" ? conversationNote(row.conversations) : null;
  const failure = row.group === "ready" ? failureLine(row, view) : null;
  if (conversation === null && failure === null) {
    return null;
  }
  return (
    <>
      {conversation !== null && <ConversationLine note={conversation} />}
      {failure !== null && (
        <p className="text-xs leading-snug text-warning">
          {failure.inline ? (
            <WithSettingsLink text={failure.text} onBeforeOpen={onClose} />
          ) : (
            <TooltipHint content={failure.text} side="top" align="start">
              <span tabIndex={0} className="cursor-default">
                Not posted
              </span>
            </TooltipHint>
          )}
        </p>
      )}
    </>
  );
}

function failureLine(
  row: Extract<PostSheetRow, { group: "ready" }>,
  view: PostingView,
): { inline: boolean; text: string } | null {
  const said = cardNoteText(row.lastFailure, false, view.posting.askedAs ?? view.reader);
  if (said === null || row.lastFailure === null) {
    return null;
  }
  return {
    inline: row.lastFailure.kind === "failed" && view.posting.stopped === null,
    text: said.hint,
  };
}

function ClampedText({ text, dimmed }: { text: string; dimmed: boolean }): ReactElement {
  const [expanded, setExpanded] = useState(false);
  const [clamped, setClamped] = useState(false);
  const ref = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    const block = ref.current;
    if (block !== null && !expanded) {
      setClamped(block.scrollHeight > block.clientHeight + 1);
    }
  }, [text, expanded]);
  return (
    <div className={cn("flex flex-col items-start gap-0.5", dimmed && "opacity-55")}>
      <Markdown
        ref={ref}
        text={text}
        className={cn(
          "space-y-2 self-stretch text-sm break-words text-foreground select-text",
          // Clamp by height: line-clamp does not reach into a fenced block or a list.
          !expanded && "max-h-[3lh] overflow-hidden",
        )}
      />
      {(clamped || expanded) && (
        <ShowAllToggle expanded={expanded} onToggle={() => setExpanded(!expanded)} />
      )}
    </div>
  );
}

function ShowAllToggle({
  expanded,
  onToggle,
}: {
  expanded: boolean;
  onToggle: () => void;
}): ReactElement {
  return (
    <button
      type="button"
      className="rounded-sm text-xs text-text-muted underline decoration-text-faint underline-offset-2 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
      onClick={onToggle}
    >
      {expanded ? "Show less" : "Show all"}
    </button>
  );
}
