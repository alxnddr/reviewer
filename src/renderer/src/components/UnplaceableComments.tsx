import { useState, type ReactElement } from "react";
import { ChevronDown, ChevronUp, MapPinOff } from "lucide-react";
import { countLabel } from "../../../shared/plural";
import type { Comment } from "../../../shared/review";
import { commentLocation } from "../../../shared/line-span";
import { Button } from "@/components/ui/button";
import { TooltipHint } from "@/components/ui/tooltip";
import { CommentBody } from "@/components/CommentBody";

type UnplaceableCommentsProps = {
  comments: Comment[];
  onDiscard: (commentId: string) => void;
  narrowed: boolean;
  onReset: () => void;
};

export function UnplaceableComments({
  comments,
  onDiscard,
  narrowed,
  onReset,
}: UnplaceableCommentsProps): ReactElement | null {
  const [expanded, setExpanded] = useState(false);

  if (comments.length === 0) {
    return null;
  }
  const count = comments.length;
  const label = unplacedLabel(count, narrowed);

  return (
    <div className="shrink-0 border-b border-border bg-sidebar">
      <div className="flex items-center gap-2 px-3 py-1.5">
        <Button
          variant="ghost"
          size="sm"
          aria-expanded={expanded}
          onClick={() => setExpanded((value) => !value)}
          className="-ml-1.5 gap-1.5 text-text-muted hover:bg-transparent hover:text-foreground dark:hover:bg-transparent"
        >
          <MapPinOff aria-hidden="true" className="size-3.5" />
          {label}
          {expanded ? (
            <ChevronUp aria-hidden="true" className="size-3.5" />
          ) : (
            <ChevronDown aria-hidden="true" className="size-3.5" />
          )}
        </Button>
        {narrowed && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => onReset()}
            className="ml-auto text-text-muted hover:bg-transparent hover:text-foreground dark:hover:bg-transparent"
          >
            Show full review
          </Button>
        )}
      </div>
      {expanded && (
        <ul className="max-h-56 overflow-y-auto px-3 pb-3">
          {comments.map((comment) => (
            <li key={comment.id} className="pt-2">
              <UnplaceableRow comment={comment} onDiscard={onDiscard} showDiscard={!narrowed} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

type UnplaceableRowProps = {
  comment: Comment;
  onDiscard: (commentId: string) => void;
  showDiscard: boolean;
};

function UnplaceableRow({ comment, onDiscard, showDiscard }: UnplaceableRowProps): ReactElement {
  const location = commentLocation(comment);

  return (
    <div className="flex flex-col gap-1.5 rounded-lg border border-border-strong bg-comment-surface px-4 py-3 font-sans text-foreground">
      <div className="flex items-center gap-2 text-xs text-text-muted">
        <TooltipHint content={location} whenTruncated side="top" align="start">
          <span className="min-w-0 truncate tabular-nums select-text">{location}</span>
        </TooltipHint>
        {showDiscard && (
          <Button
            variant="ghost"
            size="sm"
            className="ml-auto shrink-0 text-text-muted hover:bg-destructive/10 hover:text-destructive dark:hover:bg-destructive/15"
            onClick={() => onDiscard(comment.id)}
          >
            Discard
          </Button>
        )}
      </div>
      <CommentBody body={comment.body} />
    </div>
  );
}

function unplacedLabel(count: number, narrowed: boolean): string {
  if (narrowed) {
    return count === 1
      ? "1 comment isn’t in the selected commits"
      : `${count} comments aren’t in the selected commits`;
  }
  return `${countLabel(count, "comment")} couldn’t be placed`;
}
