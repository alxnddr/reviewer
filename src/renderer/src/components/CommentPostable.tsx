import { useMemo, type ReactElement, type ReactNode } from "react";
import { Check, Copy, ExternalLink, MessageSquareShare, Pencil, Send, Trash2 } from "lucide-react";
import type { Comment } from "../../../shared/review";
import {
  hasPostable,
  postableComment,
  postableReferencesFor,
  type PostableOptions,
} from "../../../shared/postable-comment";
import type { PatchFile } from "../../../shared/diff/patch";
import type { GitHubReviewThread } from "../../../shared/github-ipc";
import { connectedLogin, type GitHubCommentUrl } from "../../../shared/github-posting";
import { pullRequestLabel } from "../../../shared/pull-request";
import { Button } from "@/components/ui/button";
import { TooltipHint } from "@/components/ui/tooltip";
import { CommentEditor } from "@/components/CommentEditor";
import { Markdown } from "@/components/Markdown";
import { useCopyFeedback } from "@/lib/copy-feedback";
import { githubPostFailureMessage } from "@/lib/github-failure-message";
import { overlappingThreads } from "@/lib/pull-request-activity";
import { factsKey, usePullRequestFactsStore } from "@/stores/pull-request-facts";
import {
  byHandOffered,
  cardNote,
  cardNoteText,
  conversationNote,
  editedSincePosted,
  editedSincePostedHint,
  postable,
  postedStateOf,
  postedUrlOf,
  canPost,
  unverifiedReason,
} from "@/lib/github-posting";
import {
  OPEN_ON_GITHUB_LABEL,
  OUTSIDE_GITHUB_DIFF_HINT,
  OUTSIDE_GITHUB_DIFF_NOTE,
  githubDiffPath,
  githubFilesPageUrl,
  githubCheckNote,
  githubFilesUrl,
  githubHeadOf,
  openOnGitHubHint,
  outsideGitHubDiff,
  prHeadDrift,
  reviewedFilesFor,
  sha256Hex,
} from "@/lib/github-links";
import { reviewDrift } from "@/lib/review-drift";
import { openPostedCommentOnGitHub } from "@/lib/open-on-github";
import { readerFor } from "@/lib/github-connection";
import { headShaOf } from "@/lib/session-projection";
import { cn } from "@/lib/utils";
import { selectActiveSlice, useReviewStore } from "@/stores/review";
import { useGitHubStore } from "@/stores/github";
import { useSettingsStore } from "@/stores/settings";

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
              className={ACTION_CLASS}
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

const ACTION_CLASS =
  "text-text-muted hover:bg-foreground/10 hover:text-foreground dark:hover:bg-foreground/10";

const HEADER_CLASS = "flex h-9 items-center gap-1.5 px-4";

function PostableFrame({
  editing,
  children,
}: {
  editing: boolean;
  children: ReactNode;
}): ReactElement {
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

export function postableNow(): {
  options: PostableOptions;
  reviewedFiles: readonly PatchFile[] | null;
} {
  const slice = selectActiveSlice(useReviewStore.getState());
  const origin = slice?.reviewOrigin ?? null;
  const reviewedHead = origin?.reviewedHead ?? null;
  const reviewedFiles =
    slice === null
      ? null
      : reviewedFilesFor({
          reviewDiff: slice.reviewDiff,
          reviewSubrange: slice.reviewSubrange,
          reviewedHead,
          currentHead: headShaOf(slice.log),
          files: slice.diff.phase === "loaded" ? slice.diff.files : null,
        });
  return {
    options: {
      includeEvidence: useSettingsStore.getState().resolved.postableIncludesEvidence,
      references: postableReferencesFor(origin?.pr ?? null, reviewedHead, reviewedFiles),
    },
    reviewedFiles,
  };
}

function OutsideGitHubDiffNote({ commentId }: { commentId: string }): ReactElement | null {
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

function ByHandButtons({ comment }: { comment: Comment }): ReactElement | null {
  const pr = useReviewStore((state) => selectActiveSlice(state)?.reviewOrigin?.pr ?? null);
  const recorded = useReviewStore((state) => selectActiveSlice(state)?.reviewPath != null);
  const covered = useGitHubStore((state) => canPost(state.status, pr));
  const offered = useReviewStore((state) => {
    const slice = selectActiveSlice(state);
    return (
      slice === null ||
      byHandOffered(comment, slice.posting, slice.githubCheck, covered && recorded)
    );
  });
  if (!offered) {
    return null;
  }
  return (
    <>
      <CopyPostableButton comment={comment} />
      <OpenOnGitHubButton comment={comment} />
    </>
  );
}

const NO_THREADS: readonly GitHubReviewThread[] = [];

function CardConversation({ comment }: { comment: Comment }): ReactElement | null {
  const pr = useReviewStore((state) => selectActiveSlice(state)?.reviewOrigin?.pr ?? null);
  const reviewedHead = useReviewStore(
    (state) => selectActiveSlice(state)?.reviewOrigin?.reviewedHead ?? null,
  );
  const posted = useReviewStore((state) => {
    const slice = selectActiveSlice(state);
    return slice !== null && postedStateOf(slice.posting, comment.id) !== null;
  });
  const activity = usePullRequestFactsStore((state) =>
    pr === null ? null : (state.facts[factsKey(pr)]?.activity ?? null),
  );
  const status = useGitHubStore((state) => state.status);
  const note = useMemo(() => {
    if (pr === null || posted || activity?.phase !== "loaded") {
      return null;
    }
    return conversationNote(
      overlappingThreads({
        threads: activity.value.threads ?? NO_THREADS,
        comments: [comment],
        head: activity.value.head,
        reviewedHead,
        me: connectedLogin(status),
      }),
    );
  }, [activity, comment, posted, pr, reviewedHead, status]);
  if (note === null) {
    return null;
  }
  return <ConversationLine note={note} className="-mt-1.5 px-4 pb-1.5" />;
}

export function ConversationLine({
  note,
  className,
}: {
  note: { text: string; url: string | null };
  className?: string;
}): ReactElement {
  return (
    <p className={cn("text-xs leading-snug text-text-faint", className)}>
      {note.url === null ? (
        note.text
      ) : (
        <a
          href={note.url}
          className="inline-flex items-center gap-1 underline decoration-text-faint underline-offset-2 hover:text-foreground hover:decoration-foreground"
        >
          {note.text}
          <ExternalLink aria-hidden="true" className="size-3" />
        </a>
      )}
    </p>
  );
}

function CopyPostableButton({ comment }: { comment: Comment }): ReactElement {
  const { copied, confirm } = useCopyFeedback();

  const copy = (): void => {
    const text = postableComment(comment, postableNow().options);
    if (text === null) {
      return;
    }
    navigator.clipboard.writeText(text).then(confirm, () => {});
  };

  return (
    <TooltipHint content={copied ? "Copied" : "Copy for the author"} side="top" align="end">
      <Button
        variant="ghost"
        size="icon-xs"
        aria-label={copied ? "Copied for the author" : "Copy for the author"}
        className={ACTION_CLASS}
        onClick={copy}
      >
        {copied ? <Check /> : <Copy />}
      </Button>
    </TooltipHint>
  );
}

function OpenOnGitHubButton({ comment }: { comment: Comment }): ReactElement | null {
  const { copied, confirm } = useCopyFeedback();
  const pr = useReviewStore((state) => selectActiveSlice(state)?.reviewOrigin?.pr ?? null);
  const reviewedHead = useReviewStore(
    (state) => selectActiveSlice(state)?.reviewOrigin?.reviewedHead ?? null,
  );
  const reviewDiff = useReviewStore((state) => selectActiveSlice(state)?.reviewDiff ?? null);
  const log = useReviewStore((state) => selectActiveSlice(state)?.log ?? null);
  const prHead = useReviewStore((state) => selectActiveSlice(state)?.prHead ?? null);
  const githubCheck = useReviewStore((state) => selectActiveSlice(state)?.githubCheck ?? null);

  if (pr === null) {
    return null;
  }
  const drift = prHeadDrift({
    reviewedHead,
    githubHead: githubHeadOf(githubCheck),
    prHead,
    branchDrift: reviewDrift({ reviewedHead, reviewDiff, log }),
  });
  const hint = openOnGitHubHint(drift, githubCheckNote(githubCheck));

  const open = (): void => {
    const { options, reviewedFiles } = postableNow();
    const text = postableComment(comment, options);
    if (text === null) {
      return;
    }
    const lines = { side: comment.side, startLine: comment.startLine, endLine: comment.endLine };
    navigator.clipboard.writeText(text).then(
      () => {
        confirm();
        sha256Hex(githubDiffPath(comment.file, reviewedFiles)).then(
          (digest) => window.open(githubFilesUrl(pr, digest, lines), "_blank", "noopener"),
          () => window.open(githubFilesPageUrl(pr), "_blank", "noopener"),
        );
      },
      () => {},
    );
  };

  return (
    <TooltipHint content={copied ? "Copied. Opening GitHub" : hint} side="top" align="end">
      <Button
        variant="ghost"
        size="icon-xs"
        aria-label={copied ? "Copied for the author, opening GitHub" : OPEN_ON_GITHUB_LABEL}
        className={ACTION_CLASS}
        onClick={open}
      >
        {copied ? <Check /> : <ExternalLink />}
      </Button>
    </TooltipHint>
  );
}

function opensSentence(url: GitHubCommentUrl | null): string {
  return url === null ? "" : " Opens the comment on GitHub.";
}

function PostedMark({
  url,
  className,
  children,
}: {
  url: GitHubCommentUrl | null;
  className: string;
  children: ReactNode;
}): ReactElement {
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

function PostControls({ comment }: { comment: Comment }): ReactElement | null {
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
    noteText === null ? null : (
      <TooltipHint content={noteText.hint} side="top" align="end">
        <span tabIndex={0} className="mr-1 cursor-default text-xs text-warning">
          {noteText.label}
        </span>
      </TooltipHint>
    );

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
                className={ACTION_CLASS}
                disabled={busy}
                onClick={() => void removePendingComment(comment.id, reader)}
              >
                <Trash2 />
              </Button>
            </TooltipHint>
          )}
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
      <TooltipHint
        content={`Post to ${where} as a pending draft. Only you see it until you submit the review on GitHub.`}
        side="top"
        align="end"
      >
        <Button
          variant="ghost"
          size="xs"
          aria-label={`Post to ${where} as a pending draft`}
          className={ACTION_CLASS}
          disabled={busy}
          onClick={() => void postComments([comment.id], reader)}
        >
          <Send />
          Post
        </Button>
      </TooltipHint>
    </>
  );
}
