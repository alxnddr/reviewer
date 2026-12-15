import type { ReactElement, ReactNode } from "react";
import { Send, Trash2 } from "lucide-react";
import type { Comment } from "../../../shared/review";
import type { GitHubCommentUrl } from "../../../shared/github-posting";
import { pullRequestLabel } from "../../../shared/pull-request";
import { CARD_ACTION } from "@/components/CardAction";
import { Button } from "@/components/ui/button";
import { TooltipHint } from "@/components/ui/tooltip";
import { readerFor } from "@/lib/github-connection";
import { githubPostFailureMessage } from "@/lib/github-failure-message";
import {
  OUTSIDE_GITHUB_DIFF_HINT,
  OUTSIDE_GITHUB_DIFF_NOTE,
  outsideGitHubDiff,
} from "@/lib/github-links";
import {
  canPost,
  cardNote,
  cardNoteText,
  editedSincePosted,
  editedSincePostedHint,
  postable,
  postedStateOf,
  postedUrlOf,
  unverifiedReason,
} from "@/lib/github-posting";
import { openPostedCommentOnGitHub } from "@/lib/open-on-github";
import { cn } from "@/lib/utils";
import { useGitHubStore } from "@/stores/github";
import { selectActiveSlice, useReviewStore } from "@/stores/review";

export function OutsideGitHubDiffNote({ commentId }: { commentId: string }): ReactElement | null {
  const outside = useReviewStore((state) =>
    outsideGitHubDiff(selectActiveSlice(state)?.githubCheck ?? null, commentId),
  );
  if (!outside) {
    return null;
  }
  return (
    <TooltipHint content={OUTSIDE_GITHUB_DIFF_HINT} side="top" align="end">
      <span tabIndex={0} className="mr-1 cursor-default text-xs text-text-faint">
        {OUTSIDE_GITHUB_DIFF_NOTE}
      </span>
    </TooltipHint>
  );
}

function opensSentence(url: GitHubCommentUrl | null): string {
  return url === null ? "" : " Opens the comment on GitHub.";
}

type PostedMarkProps = {
  url: GitHubCommentUrl | null;
  className: string;
  children: ReactNode;
};

function PostedMark({ url, className, children }: PostedMarkProps): ReactElement {
  if (url === null) {
    return (
      <span tabIndex={0} className={cn("mr-1 cursor-default text-xs", className)}>
        {children}
      </span>
    );
  }
  return (
    <button
      type="button"
      className={cn(
        "mr-1 rounded-sm text-xs underline decoration-current/40 underline-offset-2 outline-none hover:text-foreground hover:decoration-current focus-visible:ring-2 focus-visible:ring-ring",
        className,
      )}
      onClick={() => openPostedCommentOnGitHub(url)}
    >
      {children}
    </button>
  );
}

type PendingMarkProps = {
  where: string;
  stale: string;
  url: GitHubCommentUrl | null;
  edited: boolean;
  covered: boolean;
  busy: boolean;
  onRemove: () => void;
};

function PendingMark({
  where,
  stale,
  url,
  edited,
  covered,
  busy,
  onRemove,
}: PendingMarkProps): ReactElement {
  return (
    <>
      <TooltipHint
        content={
          edited
            ? `${editedSincePostedHint("pending", covered)}${stale}`
            : `A draft in your pending review on ${where}: only you can see it until you submit the review on GitHub.${stale}${opensSentence(url)}`
        }
        side="top"
        align="end"
      >
        <PostedMark url={url} className={edited ? "text-warning" : "text-text-muted"}>
          {edited ? "Edited since posted" : "Pending on GitHub"}
        </PostedMark>
      </TooltipHint>
      {covered && (
        <TooltipHint content={`Remove the draft from ${where}`} side="top" align="end">
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label="Remove the pending draft from GitHub"
            className={CARD_ACTION}
            disabled={busy}
            onClick={onRemove}
          >
            <Trash2 />
          </Button>
        </TooltipHint>
      )}
    </>
  );
}

type PostButtonProps = {
  where: string;
  busy: boolean;
  onPost: () => void;
};

function PostButton({ where, busy, onPost }: PostButtonProps): ReactElement {
  return (
    <TooltipHint
      content={`Post to ${where} as a pending draft. Only you see it until you submit the review on GitHub.`}
      side="top"
      align="end"
    >
      <Button
        variant="ghost"
        size="xs"
        aria-label={`Post to ${where} as a pending draft`}
        className={CARD_ACTION}
        disabled={busy}
        onClick={onPost}
      >
        <Send />
        Post
      </Button>
    </TooltipHint>
  );
}

type CardNoteViewProps = { label: string; hint: string };

function CardNoteView({ label, hint }: CardNoteViewProps): ReactElement {
  return (
    <TooltipHint content={hint} side="top" align="end">
      <span tabIndex={0} className="mr-1 cursor-default text-xs text-warning">
        {label}
      </span>
    </TooltipHint>
  );
}

// Rendered in a CodeView portal that repaints only on its item's version bump, so PR state is read from the store, not props.
export function PostControls({ comment }: { comment: Comment }): ReactElement | null {
  const pr = useReviewStore((state) => selectActiveSlice(state)?.reviewOrigin?.pr ?? null);
  const recorded = useReviewStore((state) => selectActiveSlice(state)?.reviewPath != null);
  const covered = useGitHubStore((state) => canPost(state.status, pr));
  const githubStatus = useGitHubStore((state) => state.status);
  const posted = useReviewStore((state) => {
    const slice = selectActiveSlice(state);
    return slice === null ? null : postedStateOf(slice.posting, comment.id);
  });
  const edited = useReviewStore((state) => {
    const slice = selectActiveSlice(state);
    return slice !== null && editedSincePosted(slice.posting, comment);
  });
  const unverified = useReviewStore((state) => {
    const slice = selectActiveSlice(state);
    return slice === null ? null : unverifiedReason(slice.posting);
  });
  const offered = useReviewStore((state) => {
    const slice = selectActiveSlice(state);
    return slice !== null && postable(comment, slice.posting, slice.githubCheck);
  });
  const outside = useReviewStore((state) =>
    outsideGitHubDiff(selectActiveSlice(state)?.githubCheck ?? null, comment.id),
  );
  const busy = useReviewStore((state) => selectActiveSlice(state)?.posting.busy ?? false);
  const note = useReviewStore((state) => {
    const slice = selectActiveSlice(state);
    return slice === null ? null : cardNote(slice.posting, comment.id);
  });
  const askedAs = useReviewStore((state) => selectActiveSlice(state)?.posting.askedAs ?? null);
  const url = useReviewStore((state) => {
    const slice = selectActiveSlice(state);
    return slice === null ? null : postedUrlOf(slice.posting, comment.id);
  });
  const postComments = useReviewStore((state) => state.postComments);
  const removePendingComment = useReviewStore((state) => state.removePendingComment);

  if (pr === null) {
    return null;
  }
  const where = pullRequestLabel(pr);
  const reader = readerFor(githubStatus);
  const stale =
    unverified === null
      ? ""
      : ` Not checked against GitHub just now: ${githubPostFailureMessage(unverified, reader)}`;
  const noteText = cardNoteText(note, outside, askedAs ?? reader);
  const noteView =
    noteText === null ? null : <CardNoteView label={noteText.label} hint={noteText.hint} />;

  switch (posted) {
    case "submitted":
      return (
        <TooltipHint
          content={`It went out with a review you submitted on ${where}.${stale}${opensSentence(url)}`}
          side="top"
          align="end"
        >
          <PostedMark url={url} className="text-text-faint">
            Submitted on GitHub
          </PostedMark>
        </TooltipHint>
      );
    case "pending":
      return (
        <>
          {noteView}
          <PendingMark
            where={where}
            stale={stale}
            url={url}
            edited={edited}
            covered={covered}
            busy={busy}
            onRemove={() => void removePendingComment(comment.id, reader)}
          />
        </>
      );
    case null:
      break;
  }
  if (!covered || !offered || !recorded) {
    return noteView;
  }
  return (
    <>
      {noteView}
      <PostButton
        where={where}
        busy={busy}
        onPost={() => void postComments([comment.id], reader)}
      />
    </>
  );
}
