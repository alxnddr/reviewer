import {
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type RefObject,
} from "react";
import { ExternalLink, Send } from "lucide-react";
import { NO_RESOLUTIONS } from "../../../shared/comment-resolution";
import type { GitHubPostFailure, GitHubStatus } from "../../../shared/github-posting";
import { countLabel } from "../../../shared/plural";
import { postableComment } from "../../../shared/postable-comment";
import { pullRequestLabel, type PullRequest } from "../../../shared/pull-request";
import type { Comment } from "../../../shared/review";
import type { SessionId } from "../../../shared/session";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { TooltipHint } from "@/components/ui/tooltip";
import { CommentMarkGlyph } from "@/components/CommentMark";
import { ConversationLine, postableNow } from "@/components/CommentPostable";
import { WithSettingsLink } from "@/components/GitHubSettingsLink";
import { Markdown } from "@/components/Markdown";
import { commentLocation } from "@/lib/comment-location";
import {
  blockedSaysMore,
  postingBlocked,
  postingBlockedSentence,
  readerFor,
  type GitHubReader,
} from "@/lib/github-connection";
import { githubPostFailureMessage } from "@/lib/github-failure-message";
import { OUTSIDE_GITHUB_DIFF_HINT, OUTSIDE_GITHUB_DIFF_NOTE } from "@/lib/github-links";
import {
  canPost,
  cardNoteText,
  conversationNote,
  postBatchLabel,
  postSheet,
  rowsIn,
  unverifiedReason,
  type ConversationsOnGitHub,
  type PostingState,
  type PostSheet as PostSheetModel,
  type PostSheetAction,
  type PostSheetGroup,
  type PostSheetRow,
} from "@/lib/github-posting";
import { openFilesPageOnGitHub, openPostedCommentOnGitHub } from "@/lib/open-on-github";
import { readerLogin } from "@/lib/pull-request-activity";
import { cn } from "@/lib/utils";
import { useGitHubStore } from "@/stores/github";
import { usePostSheetStore } from "@/stores/post-sheet";
import { factsKey, usePullRequestFactsStore } from "@/stores/pull-request-facts";
import { selectActiveSlice, useReviewStore } from "@/stores/review";

// The Post to GitHub sheet: every comment of the review on screen that has text for the author,
// as it would be posted, in four groups — Ready, Held back, On GitHub, Can't post — with Post and
// Hold back on each ready one, Include on a held-back one, Remove draft on a pending one, and one
// primary button that posts the Ready group. It is the answer to "review all, hold some back,
// then post at once, or one at a time, or some one at a time and then the rest, without
// duplication": the rows and the button's batch are one reading of the comments, the marks and
// the posting state (`lib/github-posting.ts`'s `postSheet`), so a comment posted from its row or
// its card moves to On GitHub and drops out of the count in the same render.
//
// **One selection, and it is the comment's mark** (`lib/github-posting.ts`'s header has the
// argument). Hold back writes `skipped` through `setCommentResolution`, the store action the
// card's mark menu writes through; Include clears the mark. No checkbox, nothing kept here.
//
// **Never a submit.** Every post is a pending draft, and the only way to the review on GitHub is
// Finish on GitHub, a link (ghost, with the external-link glyph) to the pull request's Files tab,
// where GitHub's own Submit is. No approve, request-changes or review-body control is drawn,
// whatever the connection could do (`main/github/never-submit.test.ts` holds main to it).
//
// **The same doors as the card and the rail.** Post, Post N and Remove draft call the store's
// `postComments` and `removePendingComment`, so a pull request that moved past the reviewed commit
// raises the one `HeadMovedDialog` (`GitHubPosting.tsx`), drawn over this sheet: there is no
// second head-moved path.
//
// **Opaque, not glass**: it is a list to read closely before it goes to another person, not a
// panel to check something against the diff behind it. `max-w-2xl`, and the list scrolls between
// a fixed header and footer, so the primary button is in reach at the minimum window.
//
// **Without a way to post** (no connection, a run main refuses posting for, a sign-in lost while
// it is open) the rows are still listed so the reader can read and hold them back, the one
// sentence that says why is drawn over them with its Settings link, and no row offers Post.
//
// **Two doors open it**, both for the review on screen: the rail foot's Post to GitHub…
// (`GitHubPosting.tsx`), drawn while anything can be posted or is on GitHub, and the overview's
// Review and post… (`ReviewAndPost`, at the end of the pull request block's pending line), drawn
// only while a comment is ready.
//
// **What is not here**: a File menu item or a shortcut (the owner asked for fewer ways in), the
// pull request's moved warning (the head-moved question already asks it, at the post), and
// avatars of other commenters.

const EMPTY_COMMENTS: Comment[] = [];

/** Everything the posting surfaces draw for the review on screen, or null for one that names no
 * pull request. */
export type PostingView = {
  sessionId: SessionId;
  pr: PullRequest;
  posting: PostingState;
  sheet: PostSheetModel;
  status: GitHubStatus | null;
  /** Whether the window may post here: `canPost`, and a review with a record to post through. */
  canPostHere: boolean;
  /** Who main would post as now. */
  reader: GitHubReader;
};

/** The posting view of the review on screen, read from the stores and never asked of GitHub:
 * the open conversations on a comment's lines are the activity the overview already loaded, and
 * none until it has. */
export function usePostingView(): PostingView | null {
  const sessionId = useReviewStore((state) => state.activeSessionId);
  const pr = useReviewStore((state) => selectActiveSlice(state)?.reviewOrigin?.pr ?? null);
  const reviewedHead = useReviewStore(
    (state) => selectActiveSlice(state)?.reviewOrigin?.reviewedHead ?? null,
  );
  // A review opened before per-review records existed cannot post (`noRecord`).
  const recorded = useReviewStore((state) => selectActiveSlice(state)?.reviewPath != null);
  const comments = useReviewStore((state) => selectActiveSlice(state)?.comments ?? EMPTY_COMMENTS);
  const posting = useReviewStore((state) => selectActiveSlice(state)?.posting ?? null);
  const check = useReviewStore((state) => selectActiveSlice(state)?.githubCheck ?? null);
  const marks = useReviewStore(
    (state) => selectActiveSlice(state)?.resolvedComments ?? NO_RESOLUTIONS,
  );
  const status = useGitHubStore((state) => state.status);
  const activity = usePullRequestFactsStore((state) =>
    pr === null ? null : (state.facts[factsKey(pr)]?.activity ?? null),
  );
  const canPostHere = canPost(status, pr) && recorded;

  const conversations = useMemo((): ConversationsOnGitHub | null => {
    if (pr === null || activity?.phase !== "loaded") {
      return null;
    }
    return {
      threads: activity.value.threads ?? [],
      head: activity.value.head,
      reviewedHead,
      me: readerLogin(status, pr.owner),
    };
  }, [activity, pr, reviewedHead, status]);

  const sheet = useMemo(
    () =>
      posting === null
        ? null
        : postSheet({ comments, posting, check, resolutions: marks, conversations, canPostHere }),
    [comments, posting, check, marks, conversations, canPostHere],
  );

  if (sessionId === null || pr === null || posting === null || sheet === null) {
    return null;
  }
  return {
    sessionId,
    pr,
    posting,
    sheet,
    status,
    canPostHere,
    reader: readerFor(status, pr.owner),
  };
}

/** Why the window offers no Post here, as the sentence that says so, or null while it does —
 * or while there is nothing to post. */
function blockedReason(view: PostingView): string | null {
  const { posting, sheet, status, pr } = view;
  const anythingToPost = sheet.readyCount > 0;
  const blocked = postingBlocked(status, pr, anythingToPost);
  if (blocked !== null) {
    return blockedSaysMore(blocked, posting.failure) ? postingBlockedSentence(blocked) : null;
  }
  if (anythingToPost && !view.canPostHere && canPost(status, pr)) {
    // Covered, but the review has no record to post through.
    const noRecord: GitHubPostFailure = { code: "noRecord" };
    return githubPostFailureMessage(noRecord, view.reader);
  }
  return null;
}

/** Whether `PostingStatus` has anything to say. */
export function postingStatusShown(view: PostingView): boolean {
  return (
    view.posting.busy ||
    view.posting.failure !== null ||
    unverifiedReason(view.posting) !== null ||
    blockedReason(view) !== null
  );
}

type PostingStatusProps = {
  view: PostingView;
  /** Called before Settings opens from a link in these lines, for a caller inside a dialog. */
  onBeforeSettings?: () => void;
  lineClassName?: string;
};

/** What posting is doing or why it cannot, in the lines the rail's foot and the sheet both draw:
 * a post on its way; the failure that stopped the last one; the states not checked against
 * GitHub just now; why no Post is offered. Each line once, each sentence from
 * `lib/github-failure-message.ts` or `lib/github-connection.ts`, so the two surfaces cannot word
 * one state two ways. */
export function PostingStatus({
  view,
  onBeforeSettings,
  lineClassName,
}: PostingStatusProps): ReactElement {
  const { posting, pr, reader } = view;
  // A failure is worded for who it was asked as: a refused sign-in makes another reader since.
  const asked = posting.askedAs ?? reader;
  const unverified = unverifiedReason(posting);
  const blocked = blockedReason(view);
  const link = onBeforeSettings === undefined ? {} : { onBeforeOpen: onBeforeSettings };
  return (
    <>
      {posting.busy ? (
        <span className={lineClassName}>Posting to {pullRequestLabel(pr)}…</span>
      ) : (
        posting.failure !== null && (
          <span className={cn(lineClassName, "text-warning")}>
            {posting.stoppedPartway ? "Stopped before the rest: " : ""}
            <WithSettingsLink text={githubPostFailureMessage(posting.failure, asked)} {...link} />
          </span>
        )
      )}
      {/* The states shown are the record's last word when GitHub could not be asked just now —
          said quietly, so they are not read as fact. */}
      {!posting.busy && unverified !== null && (
        <span className={cn(lineClassName, "text-text-faint")}>
          Not checked against GitHub just now:{" "}
          <WithSettingsLink text={githubPostFailureMessage(unverified, reader)} {...link} />
        </span>
      )}
      {/* Comments written for the author, and nothing that can post them: said once, with the
          way to change it, rather than a disabled Post on every row. */}
      {!posting.busy && blocked !== null && (
        <span className={cn(lineClassName, "text-text-faint")}>
          <WithSettingsLink text={blocked} {...link} />
        </span>
      )}
    </>
  );
}

/** Whether the overview offers its way into the sheet: while the window can post here and at
 * least one comment is ready. Held back, pending and unpostable comments alone do not earn it:
 * the pending line already says what is on GitHub, and the rail's foot is the way in to them. */
export function reviewAndPostOffered(view: PostingView): boolean {
  return view.canPostHere && view.sheet.readyCount > 0;
}

/** The overview's way in, at the end of the pull request block's pending line: how many are
 * ready, and "Review and post…" — the overview has the pull request in view, and this is the
 * moment to send the review's comments to it. The overview mounts it only while
 * `reviewAndPostOffered`, so that the line is absent when it would be empty. */
export function ReviewAndPost({ view }: { view: PostingView }): ReactElement {
  const open = usePostSheetStore((state) => state.open);
  return (
    <>
      <span className="select-text">
        {countLabel(view.sheet.readyCount, "comment")} ready to post.
      </span>
      <Button
        variant="ghost"
        size="xs"
        className="h-5 px-1.5 text-sm text-foreground"
        onClick={() => open(view.sessionId)}
      >
        Review and post…
      </Button>
    </>
  );
}

const GROUP_TITLES: { [Group in PostSheetGroup]: string } = {
  ready: "Ready",
  heldBack: "Held back",
  onGitHub: "On GitHub",
  cannotPost: "Can't post",
};

const GROUP_ORDER: readonly PostSheetGroup[] = ["ready", "heldBack", "onGitHub", "cannotPost"];

/** The sheet itself, for the review it was opened for while that review is on screen. Mounted
 * once, at the app's root, beside `HeadMovedDialog`. */
export function PostSheet(): ReactElement {
  const view = usePostingView();
  const openFor = usePostSheetStore((state) => state.openFor);
  const close = usePostSheetStore((state) => state.close);
  const list = useRef<HTMLDivElement | null>(null);
  const open = view !== null && openFor === view.sessionId;
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) {
          close();
        }
      }}
    >
      {/* `p-0 gap-0`: the header, the list and the footer pad themselves, so the list can scroll
          edge to edge between them. */}
      {/* Focus lands on the list, not on its first control: the first row's location would
          open its tooltip over the heading, and the primary button would make Enter post. From
          the list, Tab reaches every row's controls and then the footer's button, and the
          arrows and PgDn scroll it. */}
      <DialogContent
        initialFocus={list}
        className="flex max-h-[calc(100%-2rem)] flex-col gap-0 p-0 sm:max-w-2xl"
      >
        {view !== null && <SheetBody view={view} onClose={close} listRef={list} />}
      </DialogContent>
    </Dialog>
  );
}

type SheetBodyProps = {
  view: PostingView;
  onClose: () => void;
  listRef: RefObject<HTMLDivElement | null>;
};

function SheetBody({ view, onClose, listRef }: SheetBodyProps): ReactElement {
  const { pr, posting, sheet, canPostHere } = view;
  const postComments = useReviewStore((state) => state.postComments);
  const status = postingStatusShown(view);
  const sendable = canPostHere && sheet.batch.length > 0;
  return (
    <>
      <DialogHeader className="px-5 pt-4 pb-3">
        <DialogTitle>Post to {pullRequestLabel(pr)}</DialogTitle>
        <DialogDescription className="text-text-muted">
          Each comment becomes a pending draft. Only you see drafts until you submit your review on
          GitHub. Reviewer never submits.
        </DialogDescription>
        {status && (
          <p className="flex flex-col gap-1 text-xs leading-snug text-text-muted">
            <PostingStatus view={view} onBeforeSettings={onClose} />
          </p>
        )}
      </DialogHeader>
      <div
        ref={listRef}
        tabIndex={-1}
        aria-label="Comments for the author"
        className="min-h-0 flex-1 overflow-y-auto border-t border-border px-5 outline-none"
      >
        {GROUP_ORDER.map((group) => (
          <SheetGroup key={group} group={group} view={view} onClose={onClose} />
        ))}
      </div>
      {/* No footer at all when it would hold nothing: an empty grey band reads as a control
          that failed to draw. */}
      {(sheet.pending > 0 || sendable) && (
        <DialogFooter className="mx-0 mb-0 items-center border-border px-5 py-3 sm:justify-between">
          <span className="flex items-center gap-2 text-xs text-text-muted">
            {sheet.pending > 0 && (
              <>
                <span>{countLabel(sheet.pending, "draft")} pending</span>
                <span aria-hidden="true" className="text-text-faint">
                  ·
                </span>
                <TooltipHint
                  content={`Open the Files tab of ${pullRequestLabel(pr)}, where you submit your review`}
                  side="top"
                  align="start"
                >
                  <Button
                    variant="ghost"
                    size="xs"
                    className="-ml-1 text-foreground"
                    onClick={() => openFilesPageOnGitHub(pr)}
                  >
                    Finish on GitHub
                    <ExternalLink />
                  </Button>
                </TooltipHint>
              </>
            )}
          </span>
          {sendable && (
            <Button
              size="sm"
              disabled={posting.busy}
              onClick={() =>
                void postComments(
                  sheet.batch.map((comment) => comment.id),
                  view.reader,
                  { sessionId: view.sessionId },
                )
              }
            >
              <Send />
              {posting.busy ? "Posting…" : postBatchLabel(sheet.batch.length, sheet.readyCount)}
            </Button>
          )}
        </DialogFooter>
      )}
    </>
  );
}

type SheetGroupProps = { group: PostSheetGroup; view: PostingView; onClose: () => void };

/** One group under its heading and count, or nothing when it is empty. */
function SheetGroup({ group, view, onClose }: SheetGroupProps): ReactElement | null {
  const rows = rowsIn(view.sheet.rows, group);
  if (rows.length === 0) {
    return null;
  }
  return (
    <section aria-label={GROUP_TITLES[group]} className="pt-3 pb-1">
      <h3 className="flex items-center gap-1.5 text-xs font-medium text-text-muted">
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

/** One comment: where it is (a link to its card), what it offers, the text as it would be
 * posted, and a quiet line about its state on GitHub. */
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
          <RowActions row={row} view={view} />
        </span>
      </div>
      <ClampedText text={text} dimmed={row.group === "heldBack" || row.group === "cannotPost"} />
      <RowNotes row={row} view={view} onClose={onClose} />
    </li>
  );
}

/** The row's state beside its actions: the mark that holds it back, where it is on GitHub, or
 * why it cannot go. Nothing for a ready one. */
function RowState({ row, view }: { row: PostSheetRow; view: PostingView }): ReactElement | null {
  switch (row.group) {
    case "ready":
      return null;
    case "heldBack":
      return (
        <span className="mr-1 flex items-center gap-1 text-xs text-text-muted">
          <CommentMarkGlyph resolution={row.mark} />
          Marked {row.mark}
        </span>
      );
    case "onGitHub": {
      const where = pullRequestLabel(view.pr);
      const word = row.state === "pending" ? "Pending" : "Submitted";
      return (
        <>
          {row.edited && (
            <TooltipHint
              content="GitHub has the text from before your edit. Remove the draft, then post the new text."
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

/** The row's buttons, as `postSheet` decided them. */
function RowActions({ row, view }: { row: PostSheetRow; view: PostingView }): ReactElement {
  return (
    <>
      {row.actions.map((action) => (
        <RowAction key={action} action={action} commentId={row.comment.id} view={view} />
      ))}
    </>
  );
}

type RowActionProps = { action: PostSheetAction; commentId: string; view: PostingView };

/** One of a row's buttons. Post and Remove draft stand down while a post or a removal is on its
 * way; a mark can be set at any time, as on the card. A switch with no `default`, so a new
 * action is a compile error here until it is drawn. */
function RowAction({ action, commentId, view }: RowActionProps): ReactElement {
  const setCommentResolution = useReviewStore((state) => state.setCommentResolution);
  const postComments = useReviewStore((state) => state.postComments);
  const removePendingComment = useReviewStore((state) => state.removePendingComment);
  const { sessionId, reader } = view;
  const busy = view.posting.busy;
  switch (action) {
    case "holdBack":
      return (
        <TooltipHint
          content="Mark it skipped, so it is not posted with the rest"
          side="top"
          align="end"
        >
          <Button
            variant="ghost"
            size="xs"
            onClick={() => setCommentResolution(commentId, "skipped", sessionId)}
          >
            Hold back
          </Button>
        </TooltipHint>
      );
    case "include":
      return (
        <TooltipHint content="Clear the mark, so it is posted with the rest" side="top" align="end">
          <Button
            variant="ghost"
            size="xs"
            onClick={() => setCommentResolution(commentId, null, sessionId)}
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

/** The quiet lines under a row's text: other people's open conversations on its lines, and what
 * stopped its last post. */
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

/** A ready row's last failure: its own sentence on the row when it was this comment's alone, or
 * the card's quiet "Not posted" with the sentence in its tooltip when the whole post failed —
 * which the lines over the list already say once. */
function failureLine(
  row: Extract<PostSheetRow, { group: "ready" }>,
  view: PostingView,
): { inline: boolean; text: string } | null {
  const said = cardNoteText(row.lastFailure, false, view.posting.askedAs ?? view.reader);
  if (said === null || row.lastFailure === null) {
    return null;
  }
  return {
    inline: row.lastFailure.kind === "failed" && view.posting.failure === null,
    text: said.hint,
  };
}

/** The text as it would be posted, three lines high until the reader asks for all of it. */
function ClampedText({ text, dimmed }: { text: string; dimmed: boolean }): ReactElement {
  const [expanded, setExpanded] = useState(false);
  const [clamped, setClamped] = useState(false);
  const ref = useRef<HTMLDivElement | null>(null);
  // Whether the clamp hides anything is a measurement, so it is taken after layout; a text that
  // fits draws no "Show all".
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
          "space-y-2 text-sm break-words text-foreground select-text",
          // Three lines by height, not `line-clamp`: a fenced block or a list inside the
          // text is its own box, which a line clamp does not reach into.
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
