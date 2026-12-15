import type { ReactElement, ReactNode } from "react";
import { MessageSquareShare, Pencil } from "lucide-react";
import type { Comment } from "../../../shared/review";
import { hasPostable } from "../../../shared/postable-comment";
import { CARD_ACTION } from "@/components/CardAction";
import { CardConversation } from "@/components/CommentConversation";
import { CommentEditor } from "@/components/CommentEditor";
import { ByHandButtons } from "@/components/CommentPostableByHand";
import { OutsideGitHubDiffNote, PostControls } from "@/components/CommentPostablePosting";
import { Markdown } from "@/components/Markdown";
import { Button } from "@/components/ui/button";
import { TooltipHint } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

type CommentPostableProps = {
  comment: Comment;
  editing: boolean;
  onEdit: () => void;
  onSave: (postable: string) => void;
  onCancel: () => void;
};

export function CommentPostable({
  comment,
  editing,
  onEdit,
  onSave,
  onCancel,
}: CommentPostableProps): ReactElement | null {
  if (!hasPostable(comment)) {
    return null;
  }

  if (editing) {
    return (
      <PostableFrame editing>
        <div className={HEADER_CLASS}>
          <PostableLabel />
        </div>
        <div className="px-4 pb-3">
          <CommentEditor
            field="postable"
            initialText={comment.postable}
            saveLabel="Save"
            onSave={onSave}
            onCancel={onCancel}
          />
        </div>
      </PostableFrame>
    );
  }

  return (
    <PostableFrame editing={false}>
      <div className={HEADER_CLASS}>
        <PostableLabel />
        <span className="ml-auto flex items-center gap-0.5">
          <OutsideGitHubDiffNote commentId={comment.id} />
          <PostControls comment={comment} />
          <ByHandButtons comment={comment} />
          <TooltipHint content="Edit for the author" side="top" align="end">
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label="Edit the comment for the author"
              className={CARD_ACTION}
              onClick={onEdit}
            >
              <Pencil />
            </Button>
          </TooltipHint>
        </span>
      </div>
      <CardConversation comment={comment} />
      <Markdown
        text={comment.postable}
        className="space-y-2 px-4 pb-3 text-sm break-words text-foreground select-text"
      />
    </PostableFrame>
  );
}

const HEADER_CLASS = "flex h-9 items-center gap-1.5 px-4";

type PostableFrameProps = {
  editing: boolean;
  children: ReactNode;
};

function PostableFrame({ editing, children }: PostableFrameProps): ReactElement {
  return (
    <div
      className={cn(
        "flex flex-col transition-shadow",
        editing && "focus-within:shadow-[inset_2px_0_0_var(--ring)]",
      )}
    >
      {children}
    </div>
  );
}

function PostableLabel(): ReactElement {
  return (
    <span className="flex items-center gap-1.5 text-xs text-text-muted">
      <MessageSquareShare aria-hidden="true" className="size-3.5" />
      For the author
    </span>
  );
}
