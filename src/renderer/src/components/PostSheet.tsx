import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type RefObject,
} from "react";
import { CircleCheck, ExternalLink, Send } from "lucide-react";
import { NO_DISCARDS } from "../../../shared/comment-discard";
import {
  connectedLogin,
  type GitHubPostFailure,
  type GitHubStatus,
  type ReviewSubmission,
} from "../../../shared/github-posting";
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
import { Textarea } from "@/components/ui/textarea";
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
  editedSincePostedHint,
  postBatchLabel,
  postSheet,
  rowsIn,
  stoppedLine,
  submitPanel,
  submittedSentence,
  type SubmitPanel as SubmitPanelModel,
  unverifiedReason,
  type ConversationsOnGitHub,
  type PostingState,
  type PostSheet as PostSheetModel,
  type PostSheetAction,
  type PostSheetGroup,
  type PostSheetRow,
} from "@/lib/github-posting";
import {
  openFilesPageOnGitHub,
  openPostedCommentOnGitHub,
  openPullRequestOnGitHub,
} from "@/lib/open-on-github";
import { cn } from "@/lib/utils";
import { useGitHubStore } from "@/stores/github";
import { draftFor, usePostSheetStore } from "@/stores/post-sheet";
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
// **One selection, and it is the comment's discard** (`lib/github-posting.ts`'s header has the
// argument). Hold back writes a discard through `setCommentDiscard`, the store action the card's
// Discard writes through; Include restores it. No checkbox, nothing kept here.
//
// **Post as drafts, or submit.** The footer posts the Ready group as pending drafts, or opens the
// submit panel in place of the list: comment, approve or request changes, an optional summary, a
// line saying what goes, and Submit, which posts the same group and then submits the reader's
// pending review. That Submit is the only control in the app that submits (the pull request
// block's Submit review… opens this panel); no shortcut reaches it.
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
// **Two doors open it**, both for the review on screen and both named Post to GitHub…, because a
// door is named for the one sheet it opens: the rail foot's (`GitHubPosting.tsx`), drawn while
// anything can be posted or is on GitHub, and the Summary's (`PostReadyButton`, on its Findings
// heading, "Post 3 to GitHub…"), drawn only while a comment is ready.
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
  /** Whether GitHub says the reader opened this pull request, which they can only comment on. */
  ownPullRequest: boolean;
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
  const discards = useReviewStore((state) => selectActiveSlice(state)?.discards ?? NO_DISCARDS);
  const status = useGitHubStore((state) => state.status);
  const activity = usePullRequestFactsStore((state) =>
    pr === null ? null : (state.facts[factsKey(pr)]?.activity ?? null),
  );
  const author = usePullRequestFactsStore((state) => {
    const info = pr === null ? null : (state.facts[factsKey(pr)]?.info ?? null);
    return info?.phase === "loaded" ? info.value.author : null;
  });
  const me = connectedLogin(status);
  const canPostHere = canPost(status, pr) && recorded;

  const conversations = useMemo((): ConversationsOnGitHub | null => {
    if (pr === null || activity?.phase !== "loaded") {
      return null;
    }
    return {
      threads: activity.value.threads ?? [],
      head: activity.value.head,
      reviewedHead,
      me: connectedLogin(status),
    };
  }, [activity, pr, reviewedHead, status]);

  const sheet = useMemo(
    () =>
      posting === null
        ? null
        : postSheet({ comments, posting, check, discards, conversations, canPostHere }),
    [comments, posting, check, discards, conversations, canPostHere],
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
    reader: readerFor(status),
    ownPullRequest: author !== null && me !== null && author.toLowerCase() === me.toLowerCase(),
  };
}

/** Opens the sheet on its submit panel for the review on screen, with the last submit's outcome
 * forgotten. The pull request block's Submit review… and the sheet's own footer use it. */
export function useOpenSubmitPanel(): (sessionId: SessionId) => void {
  const open = usePostSheetStore((state) => state.open);
  const dropDraft = usePostSheetStore((state) => state.dropDraft);
  const clearSubmission = useReviewStore((state) => state.clearSubmission);
  return (sessionId) => {
    // A submit that went while the sheet was closed spent its summary and choice too: kept, they
    // would offer the same review again, and a second press would publish a second one.
    if (useReviewStore.getState().sessions[sessionId]?.posting.submission?.phase === "submitted") {
      dropDraft(sessionId);
    }
    clearSubmission(sessionId);
    open(sessionId, "submit");
  };
}

/** Why the window offers no Post here, as the sentence that says so, or null while it does —
 * or while there is nothing to post. */
function blockedReason(view: PostingView): string | null {
  const { posting, sheet, status, pr } = view;
  const anythingToPost = sheet.readyCount > 0;
  const blocked = postingBlocked(status, pr, anythingToPost);
  if (blocked !== null) {
    return blockedSaysMore(blocked, posting.stopped?.failure ?? null)
      ? postingBlockedSentence(blocked)
      : null;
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
    view.posting.stopped !== null ||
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
  const stopped = stoppedLine(posting, asked);
  const unverified = unverifiedReason(posting);
  const blocked = blockedReason(view);
  const link = onBeforeSettings === undefined ? {} : { onBeforeOpen: onBeforeSettings };
  return (
    <>
      {posting.busy ? (
        <span className={lineClassName}>Posting to {pullRequestLabel(pr)}…</span>
      ) : (
        stopped !== null && (
          <span className={cn(lineClassName, "text-warning")}>
            <WithSettingsLink text={stopped} {...link} />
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

/** Whether the Summary offers its way into the sheet: while the window can post here and at
 * least one comment is ready. Held back, pending and unpostable comments alone do not earn it:
 * the pull request block's pending line already says what is on GitHub, and the rail's foot is
 * the way in to them. */
export function readyToPostOffered(view: PostingView): boolean {
  return view.canPostHere && view.sheet.readyCount > 0;
}

/** The Summary's way in, on its Findings heading: Post N to GitHub…, the rail foot's name for the
 * same sheet with the count it would send in it — the sheet's Ready group, so the number on the
 * button and the batch the sheet's own button sends cannot disagree. The page mounts it only
 * while `readyToPostOffered`. */
export function PostReadyButton({ view }: { view: PostingView }): ReactElement {
  const open = usePostSheetStore((state) => state.open);
  return (
    <Button variant="outline" size="sm" onClick={() => open(view.sessionId)}>
      <Send aria-hidden="true" data-icon="inline-start" />
      {`Post ${view.sheet.readyCount} to GitHub…`}
    </Button>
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
  const { pr } = view;
  const panel = usePostSheetStore((state) => state.panel);
  const submission = view.posting.submission;
  const status = postingStatusShown(view);
  const submitting = panel === "submit" && view.canPostHere;
  return (
    <>
      <DialogHeader className="px-5 pt-4 pb-3">
        <DialogTitle>
          {sheetTitle(submitting, submission?.phase === "submitted")} {pullRequestLabel(pr)}
        </DialogTitle>
        <DialogDescription className="text-text-muted">
          {submitting
            ? "Everyone on the pull request sees your review and its comments once it is submitted."
            : "Post comments as pending drafts only you see, or submit them as your review."}
        </DialogDescription>
        {status && (
          <p className="flex flex-col gap-1 text-xs leading-snug text-text-muted">
            <PostingStatus view={view} onBeforeSettings={onClose} />
          </p>
        )}
      </DialogHeader>
      {submitting ? (
        submission?.phase === "submitted" ? (
          <SubmittedPanel
            sessionId={view.sessionId}
            pr={pr}
            sentence={submittedSentence(submission.submitAs, submission.comments)}
            onClose={onClose}
          />
        ) : (
          <SubmitPanelBody view={view} />
        )
      ) : (
        <CommentsPanel view={view} onClose={onClose} listRef={listRef} />
      )}
    </>
  );
}

function sheetTitle(submitting: boolean, submitted: boolean): string {
  if (!submitting) {
    return "Post to";
  }
  return submitted ? "Review submitted on" : "Submit your review on";
}

/** The comments, by group, and the footer that posts them as drafts or opens the submit panel. */
function CommentsPanel({ view, onClose, listRef }: SheetBodyProps): ReactElement {
  const { pr, posting, sheet, canPostHere } = view;
  const postComments = useReviewStore((state) => state.postComments);
  const openSubmit = useOpenSubmitPanel();
  const sendable = canPostHere && sheet.batch.length > 0;
  return (
    <>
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
      {(sheet.pending > 0 || canPostHere) && (
        <DialogFooter className="mx-0 mb-0 items-center border-border px-5 py-3 sm:justify-between">
          <span className="flex items-center gap-2 text-xs text-text-muted">
            {sheet.pending > 0 && (
              <span className="mr-1">{countLabel(sheet.pending, "draft")} pending</span>
            )}
            {/* Without a way to submit from here, GitHub's own Submit is the way. */}
            {sheet.pending > 0 && !canPostHere && (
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
            )}
          </span>
          {canPostHere && (
            <span className="flex items-center gap-2">
              {sendable && (
                <Button
                  size="sm"
                  variant="outline"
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
              <Button size="sm" disabled={posting.busy} onClick={() => openSubmit(view.sessionId)}>
                Submit review…
              </Button>
            </span>
          )}
        </DialogFooter>
      )}
    </>
  );
}

const SUBMIT_CHOICES: readonly { submitAs: ReviewSubmission; label: string; hint: string }[] = [
  { submitAs: "comment", label: "Comment", hint: "Feedback, without a verdict." },
  { submitAs: "approve", label: "Approve", hint: "Ready to merge as it is." },
  { submitAs: "requestChanges", label: "Request changes", hint: "Needs changes before merging." },
];

/** The submit panel: how the review goes, an optional summary, what goes with it, and Submit —
 * the one press in the app that submits a review. */
function SubmitPanelBody({ view }: { view: PostingView }): ReactElement {
  const { sheet, posting, sessionId } = view;
  // The kept draft, read whole: a selector that built the default would be a new object on every
  // call, which React reads as a store that never settles.
  const draft = draftFor(
    usePostSheetStore((state) => state.draft),
    sessionId,
  );
  const editDraft = usePostSheetStore((state) => state.editDraft);
  const show = usePostSheetStore((state) => state.show);
  const submitReview = useReviewStore((state) => state.submitReview);
  const chosen = useRef<HTMLInputElement | null>(null);
  const choice = { submitAs: draft.submitAs, summary: draft.summary };
  const model = submitPanel({
    choice,
    posting: sheet.batch.length,
    pending: sheet.pending,
    ownPullRequest: view.ownPullRequest,
  });
  const sending = posting.submission?.phase === "sending";
  const failure = posting.submission?.phase === "failed" ? posting.submission.failure : null;
  const note = submitNote(failure, model.blocked, posting.askedAs ?? view.reader);
  // The panel opens on the choice already made, so arrow keys move between the three.
  useEffect(() => {
    chosen.current?.focus();
  }, []);
  return (
    <>
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto border-t border-border px-5 py-4">
        <fieldset className="grid grid-cols-3 gap-2" disabled={sending}>
          <legend className="sr-only">Submit as</legend>
          {SUBMIT_CHOICES.map((option) => {
            const refused = view.ownPullRequest && option.submitAs !== "comment";
            const checked = option.submitAs === draft.submitAs;
            return (
              <label
                key={option.submitAs}
                className={cn(
                  "flex cursor-pointer items-start gap-2 rounded-md border border-border px-3 py-2 transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring",
                  checked && "border-ring bg-muted/60",
                  refused && "cursor-not-allowed opacity-50",
                )}
              >
                <input
                  ref={checked ? chosen : undefined}
                  type="radio"
                  name="submit-as"
                  value={option.submitAs}
                  checked={checked}
                  disabled={refused}
                  className="mt-1 accent-foreground outline-none"
                  onChange={() => editDraft({ submitAs: option.submitAs })}
                />
                <span className="flex min-w-0 flex-col">
                  <span className="text-sm text-foreground">{option.label}</span>
                  <span className="text-xs leading-snug text-text-muted">{option.hint}</span>
                </span>
              </label>
            );
          })}
        </fieldset>
        {view.ownPullRequest && (
          <p className="-mt-1 text-xs text-text-muted">
            It is your pull request, so GitHub takes your review only as a comment.
          </p>
        )}
        <label className="flex flex-col gap-1.5">
          <span className="text-xs text-text-muted">Summary (optional)</span>
          <Textarea
            value={draft.summary}
            rows={3}
            disabled={sending}
            placeholder="What you think of the change as a whole"
            className="max-h-40 min-h-18 resize-none overflow-y-auto"
            onChange={(event) => editDraft({ summary: event.target.value })}
          />
        </label>
        <p className="text-xs text-text-muted">{model.whatGoes}</p>
        {note !== null && (
          <p
            className={cn(
              "text-xs leading-snug",
              note.warning ? "text-warning" : "text-text-muted",
            )}
          >
            <WithSettingsLink text={note.text} />
          </p>
        )}
      </div>
      <DialogFooter className="mx-0 mb-0 items-center border-border px-5 py-3 sm:justify-between">
        <Button variant="ghost" size="sm" disabled={sending} onClick={() => show("comments")}>
          Back
        </Button>
        <Button
          size="sm"
          disabled={posting.busy || model.blocked !== null}
          onClick={() =>
            void submitReview(
              sheet.batch.map((comment) => comment.id),
              choice,
              view.reader,
              { sessionId },
            )
          }
        >
          {sending ? "Submitting…" : "Submit review"}
        </Button>
      </DialogFooter>
    </>
  );
}

/** The panel's one line under what goes: why the last submit did not go, else why this choice
 * cannot go yet (the own pull request's refusal is said beside the choices). */
function submitNote(
  failure: GitHubPostFailure | null,
  blocked: SubmitPanelModel["blocked"],
  reader: GitHubReader,
): { text: string; warning: boolean } | null {
  if (failure !== null) {
    return { text: githubPostFailureMessage(failure, reader), warning: true };
  }
  return blocked === "nothingToSubmit"
    ? { text: "Write a summary, or approve, to submit with no comments.", warning: false }
    : null;
}

/** What the panel says once the review went: as what, how many comments, and the way to it. */
function SubmittedPanel({
  sessionId,
  pr,
  sentence,
  onClose,
}: {
  sessionId: SessionId;
  pr: PullRequest;
  sentence: string;
  onClose: () => void;
}): ReactElement {
  const dropDraft = usePostSheetStore((state) => state.dropDraft);
  // The submitted review's summary is spent, however the submit got here (a moved head's
  // "Submit anyway" included): the next one starts empty.
  useEffect(() => {
    dropDraft(sessionId);
  }, [dropDraft, sessionId]);
  return (
    <>
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 border-t border-border px-5 py-10 text-center">
        <CircleCheck aria-hidden="true" className="size-6 text-diff-add-fg" />
        <p className="text-sm text-foreground">{sentence}</p>
      </div>
      <DialogFooter className="mx-0 mb-0 items-center border-border px-5 py-3">
        <Button variant="outline" size="sm" onClick={() => openPullRequestOnGitHub(pr)}>
          View on GitHub
          <ExternalLink />
        </Button>
        <Button size="sm" onClick={onClose}>
          Done
        </Button>
      </DialogFooter>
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

/** The row's state beside its actions: the discard that holds it back, where it is on GitHub, or
 * why it cannot go. Nothing for a ready one. */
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
 * way; a discard can be set at any time, as on the card. A switch with no `default`, so a new
 * action is a compile error here until it is drawn. */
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
    inline: row.lastFailure.kind === "failed" && view.posting.stopped === null,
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
          "space-y-2 self-stretch text-sm break-words text-foreground select-text",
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
