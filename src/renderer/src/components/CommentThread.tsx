import { type ReactElement } from "react";
import { History, Pencil, Trash2 } from "lucide-react";
import type { Comment, CommentProse } from "../../../shared/review";
import type { CommentDiscard } from "../../../shared/comment-discard";
import { Button } from "@/components/ui/button";
import { TooltipHint } from "@/components/ui/tooltip";
import { CommentBody } from "@/components/CommentBody";
import { CommentEvidence } from "@/components/CommentEvidence";
import { CommentPostable } from "@/components/CommentPostable";
import { CommentMeta } from "@/components/CommentMeta";
import { CommentMark, DiscardToggle } from "@/components/CommentMark";
import { CopyCommentPromptButton } from "@/components/CopyPromptButton";
import { OpenCommentOnGitHubButton } from "@/components/OpenOnGitHub";
import { commentLocation } from "@/lib/comment-location";
import { cn } from "@/lib/utils";

type CommentThreadProps = {
  comment: Comment;
  outdated: boolean;
  active: boolean;
  discard: CommentDiscard | null;
  editingPostable: boolean;
  onEdit: (field: CommentProse) => void;
  onSavePostable: (postable: string) => void;
  onCancelEdit: () => void;
  onDiscard: () => void;
  onToggleDiscard: () => void;
};

export function CommentThread({
  comment,
  outdated,
  active,
  discard,
  editingPostable,
  onEdit,
  onSavePostable,
  onCancelEdit,
  onDiscard,
  onToggleDiscard,
}: CommentThreadProps): ReactElement {
  const location = commentLocation(comment);

  return (
    <div className="group/comment relative">
      <div
        className={cn(
          "divide-y divide-border-strong overflow-hidden rounded-lg border border-border-strong bg-comment-surface font-sans text-foreground shadow-surface transition-[color,background-color,border-color,opacity]",
          discard !== null && "opacity-55 group-hover/comment:opacity-100 focus-within:opacity-100",
          active && "border-primary ring-3 ring-primary/25",
        )}
      >
        <div className="px-4 py-3">
          {outdated && (
            <div className="mb-1.5 flex min-w-0 items-center gap-1.5 text-xs">
              <History aria-hidden="true" className="size-3 shrink-0 text-warning" />
              <span className="mr-1.5 shrink-0 text-muted-foreground">Outdated</span>
              <TooltipHint content={location} whenTruncated side="top" align="start">
                <span className="truncate font-mono text-text-faint tabular-nums select-text">
                  {location}
                </span>
              </TooltipHint>
            </div>
          )}
          <CommentMark discard={discard} className="mb-1.5" />
          <CommentMeta comment={comment} className="mb-1.5 flex-wrap" />
          <CommentBody body={comment.body} />
        </div>
        <CommentPostable
          comment={comment}
          editing={editingPostable}
          onEdit={() => onEdit("postable")}
          onSave={onSavePostable}
          onCancel={onCancelEdit}
        />
        {comment.evidence !== undefined && <CommentEvidence evidence={comment.evidence} />}
      </div>
      <div className="absolute right-2 bottom-full mb-1 flex items-center gap-0.5 rounded-lg bg-popover p-0.5 opacity-0 shadow-md ring-1 ring-foreground/10 transition-opacity duration-(--duration-fast) group-hover/comment:opacity-100 focus-within:opacity-100">
        <OpenCommentOnGitHubButton
          comment={comment}
          className="text-text-muted hover:bg-foreground/10 hover:text-foreground dark:hover:bg-foreground/10"
        />
        <DiscardToggle discarded={discard !== null} onToggle={onToggleDiscard} />
        <CopyCommentPromptButton commentId={comment.id} />
        <TooltipHint content="Edit finding" side="top" align="center">
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label="Edit finding"
            className="text-text-muted hover:bg-foreground/10 hover:text-foreground dark:hover:bg-foreground/10"
            onClick={() => onEdit("body")}
          >
            <Pencil />
          </Button>
        </TooltipHint>
        <TooltipHint content="Delete comment" side="top" align="end">
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label="Delete comment"
            className="text-text-muted hover:bg-destructive/10 hover:text-destructive dark:hover:bg-destructive/15"
            onClick={onDiscard}
          >
            <Trash2 />
          </Button>
        </TooltipHint>
      </div>
    </div>
  );
}
