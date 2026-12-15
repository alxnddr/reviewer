import { memo, type ReactElement } from "react";
import type { Comment } from "../../../shared/review";
import { Check, Copy } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ShortcutHint } from "@/components/ui/kbd";
import { TooltipHint } from "@/components/ui/tooltip";
import { useCopiedFlash } from "@/lib/copy-feedback";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { countLabel } from "../../../shared/plural";
import { tallyDiscards, NO_DISCARDS } from "../../../shared/comment-discard";
import { selectActiveSlice, useReviewStore } from "@/stores/review";

function CopyGlyph({ copied }: { copied: boolean }): ReactElement {
  return copied ? <Check /> : <Copy />;
}

export const CopyCommentPromptButton = memo(function CopyCommentPromptButton({
  commentId,
}: {
  commentId: string;
}): ReactElement {
  const copyCommentPrompt = useReviewStore((state) => state.copyCommentPrompt);
  const nonce = useReviewStore((state) => {
    const copy = state.promptCopy;
    return copy?.scope === "comment" && copy.commentId === commentId ? copy.nonce : null;
  });
  const copied = useCopiedFlash(nonce);

  return (
    <TooltipHint
      content={copied ? "Copied" : <ShortcutHint id="comment.copyPrompt" />}
      side="top"
      align="start"
    >
      <Button
        variant="ghost"
        size="icon-xs"
        aria-label={copied ? "Comment copied as a prompt" : "Copy comment as a prompt"}
        className="text-text-muted hover:bg-foreground/10 hover:text-foreground dark:hover:bg-foreground/10"
        onClick={() => void copyCommentPrompt(commentId)}
      >
        <CopyGlyph copied={copied} />
      </Button>
    </TooltipHint>
  );
});

export function CopyAllCommentsPromptButton(): ReactElement {
  const copyAllCommentsPrompt = useReviewStore((state) => state.copyAllCommentsPrompt);
  const nonce = useReviewStore((state) =>
    state.promptCopy?.scope === "all" ? state.promptCopy.nonce : null,
  );
  const copied = useCopiedFlash(nonce);
  const comments = useReviewStore((state) => selectActiveSlice(state)?.comments ?? EMPTY_COMMENTS);
  const discards = useReviewStore((state) => selectActiveSlice(state)?.discards ?? NO_DISCARDS);
  const { open, total } = tallyDiscards(comments, discards);

  const label = copied ? "All comments copied as a prompt" : "Copy all comments as a prompt";
  const button = (onClick?: () => void) => (
    <Button
      variant="chrome"
      size="icon-xs"
      aria-label={label}
      className="shrink-0 text-text-muted"
      onClick={onClick}
    >
      <CopyGlyph copied={copied} />
    </Button>
  );
  const hint = copied ? "Copied" : <ShortcutHint id="comment.copyAllPrompts" />;

  if (open === total) {
    return (
      <TooltipHint content={hint} side="right" align="center">
        {button(() => void copyAllCommentsPrompt())}
      </TooltipHint>
    );
  }

  return (
    <DropdownMenu>
      <TooltipHint content={hint} side="right" align="center">
        <DropdownMenuTrigger render={button()} />
      </TooltipHint>
      <DropdownMenuContent align="end" className="w-auto min-w-48">
        <DropdownMenuItem className="min-h-7" onClick={() => void copyAllCommentsPrompt()}>
          {`Copy ${countLabel(open, "kept comment")}`}
        </DropdownMenuItem>
        <DropdownMenuItem
          className="min-h-7"
          onClick={() => void copyAllCommentsPrompt({ includeDiscarded: true })}
        >
          {`Copy all ${total}, discarded included`}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const EMPTY_COMMENTS: Comment[] = [];
