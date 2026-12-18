import { useEffect, useRef, type ReactElement, type RefObject } from "react";
import { CircleCheck, ExternalLink, Send } from "lucide-react";
import { type GitHubPostFailure, type ReviewSubmission } from "../../../shared/github-posting";
import { countLabel } from "../../../shared/plural";
import { pullRequestLabel, type PullRequest } from "../../../shared/pull-request";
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
import { WithSettingsLink } from "@/components/GitHubSettingsLink";
import { type GitHubReader } from "@/lib/github-connection";
import { githubPostFailureMessage } from "@/lib/github-failure-message";
import { type SubmitPanel as SubmitPanelModel } from "@/lib/github-submit-panel";
import { submittedSentence } from "@/lib/github-submit-panel";
import { submitPanel } from "@/lib/github-submit-panel";
import { postBatchLabel } from "@/lib/github-post-sheet";
import { openFilesPageOnGitHub, openPullRequestOnGitHub } from "@/lib/open-on-github";
import { cn } from "@/lib/utils";
import { draftFor, usePostSheetStore } from "@/stores/post-sheet";
import { useReviewStore } from "@/stores/review";
import { PostingStatus } from "@/components/PostingStatus";
import { GROUP_ORDER, SheetGroup } from "@/components/PostSheetRows";
import {
  postingStatusShown,
  submitBlocked,
  usePostingView,
  type PostingView,
} from "@/lib/use-posting-view";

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
      {/* Initial focus on the list: the first row's tooltip would cover the title, and the primary button would make Enter post. */}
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
  const submission = view.posting.submission;
  const blocked = submitBlocked(view);
  const status = postingStatusShown(view, blocked !== null);
  return (
    <>
      <DialogHeader className="px-5 pt-4 pb-3">
        <DialogTitle>
          {submission?.phase === "submitted" ? "Review submitted on" : "Submit your review on"}{" "}
          {pullRequestLabel(view.pr)}
        </DialogTitle>
        <DialogDescription className="text-text-muted">
          Post comments as drafts only you see, or submit them with your review for everyone on the
          pull request.
        </DialogDescription>
        {status && (
          <p className="flex flex-col gap-1 text-xs leading-snug text-text-muted">
            <PostingStatus view={view} onBeforeSettings={onClose} hideBlocked={blocked !== null} />
          </p>
        )}
      </DialogHeader>
      {submission?.phase === "submitted" ? (
        <SubmittedPanel
          sessionId={view.sessionId}
          pr={view.pr}
          sentence={submittedSentence(submission.submitAs, submission.comments)}
          onClose={onClose}
        />
      ) : (
        <>
          <CommentRows view={view} onClose={onClose} listRef={listRef} />
          {blocked === null ? (
            <SubmitPanelBody view={view} />
          ) : (
            <BlockedPanel view={view} reason={blocked} onClose={onClose} />
          )}
        </>
      )}
    </>
  );
}

function CommentRows({ view, onClose, listRef }: SheetBodyProps): ReactElement {
  return (
    <div
      ref={listRef}
      tabIndex={-1}
      aria-label="Comments for the author"
      className="min-h-16 flex-1 overflow-y-auto border-t border-border px-5 pb-2 outline-none"
    >
      {view.sheet.rows.length === 0 ? (
        <p className="py-4 text-sm text-text-muted">
          {submitBlocked(view) !== null || view.sheet.pending > 0
            ? "No comments to post from this review."
            : "No comments to post. Approve, or write a summary, to submit."}
        </p>
      ) : (
        GROUP_ORDER.map((group) => (
          <SheetGroup key={group} group={group} view={view} onClose={onClose} />
        ))
      )}
    </div>
  );
}

function BlockedPanel({
  view,
  reason,
  onClose,
}: {
  view: PostingView;
  reason: string;
  onClose: () => void;
}): ReactElement {
  const { pr, sheet } = view;
  return (
    <>
      <p className="shrink-0 border-t border-border px-5 py-4 text-sm leading-snug text-text-muted">
        <WithSettingsLink text={reason} onBeforeOpen={onClose} />
      </p>
      {sheet.pending > 0 && (
        <DialogFooter className="mx-0 mb-0 items-center border-border px-5 py-3 sm:justify-between">
          <span className="text-xs text-text-muted">
            {countLabel(sheet.pending, "draft")} pending
          </span>
          <TooltipHint
            content={`Open the Files tab of ${pullRequestLabel(pr)}, where you submit your review`}
            side="top"
            align="end"
          >
            <Button variant="outline" size="sm" onClick={() => openFilesPageOnGitHub(pr)}>
              Finish on GitHub
              <ExternalLink />
            </Button>
          </TooltipHint>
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

function SubmitPanelBody({ view }: { view: PostingView }): ReactElement {
  const { sheet, posting, sessionId } = view;
  const draft = draftFor(
    usePostSheetStore((state) => state.draft),
    sessionId,
  );
  const submitReview = useReviewStore((state) => state.submitReview);
  const postComments = useReviewStore((state) => state.postComments);
  const choice = { submitAs: draft.submitAs, summary: draft.summary };
  const batch = sheet.batch.map((comment) => comment.id);
  const model = submitPanel({
    choice,
    posting: batch.length,
    pending: sheet.pending,
    ownPullRequest: view.ownPullRequest,
  });
  const sending = posting.submission?.phase === "sending";
  return (
    <>
      <SubmitForm view={view} draft={draft} model={model} sending={sending} />
      <DialogFooter className="mx-0 mb-0 items-center border-border px-5 py-3 sm:justify-between">
        <span className="text-xs text-text-muted">
          {sheet.pending > 0 && `${countLabel(sheet.pending, "draft")} pending`}
        </span>
        <span className="flex items-center gap-2">
          {batch.length > 0 && (
            <Button
              size="sm"
              variant="outline"
              disabled={posting.busy}
              onClick={() => void postComments(batch, view.reader, { sessionId })}
            >
              <Send />
              {posting.busy && !sending
                ? "Posting…"
                : postBatchLabel(batch.length, sheet.readyCount)}
            </Button>
          )}
          <Button
            size="sm"
            disabled={posting.busy || model.blocked !== null}
            onClick={() => void submitReview(batch, choice, view.reader, { sessionId })}
          >
            {sending ? "Submitting…" : "Submit review"}
          </Button>
        </span>
      </DialogFooter>
    </>
  );
}

type SubmitFormProps = {
  view: PostingView;
  draft: ReturnType<typeof draftFor>;
  model: SubmitPanelModel;
  sending: boolean;
};

function SubmitForm({ view, draft, model, sending }: SubmitFormProps): ReactElement {
  const { sheet, posting } = view;
  const editDraft = usePostSheetStore((state) => state.editDraft);
  const failure = posting.submission?.phase === "failed" ? posting.submission.failure : null;
  // With nothing listed, the empty list already says what a submit needs.
  const listedBlock = sheet.rows.length === 0 ? null : model.blocked;
  const note = submitNote(failure, listedBlock, posting.askedAs ?? view.reader);
  return (
    <div className="flex shrink-0 flex-col gap-3 border-t border-border bg-muted/30 px-5 py-4 short:gap-2 short:py-3">
      <SubmitChoices
        submitAs={draft.submitAs}
        ownPullRequest={view.ownPullRequest}
        sending={sending}
      />
      {view.ownPullRequest && (
        <p className="-mt-1 text-xs text-text-muted">
          It is your pull request, so GitHub takes your review only as a comment.
        </p>
      )}
      <label className="flex flex-col gap-1.5">
        <span className="sr-only">Summary</span>
        <Textarea
          value={draft.summary}
          rows={2}
          disabled={sending}
          placeholder="Summary (optional): what you think of the change as a whole"
          className="max-h-32 min-h-14 resize-none overflow-y-auto bg-popover"
          onChange={(event) => editDraft({ summary: event.target.value })}
        />
      </label>
      {(sheet.rows.length > 0 || sheet.pending > 0 || note !== null) && (
        <p className="text-xs text-text-muted">
          {model.whatGoes}
          {note !== null && (
            <span className={cn("ml-1", note.warning && "text-warning")}>
              <WithSettingsLink text={note.text} />
            </span>
          )}
        </p>
      )}
    </div>
  );
}

type SubmitChoicesProps = {
  submitAs: ReviewSubmission;
  ownPullRequest: boolean;
  sending: boolean;
};

function SubmitChoices({ submitAs, ownPullRequest, sending }: SubmitChoicesProps): ReactElement {
  const editDraft = usePostSheetStore((state) => state.editDraft);
  return (
    <fieldset className="grid grid-cols-3 gap-2" disabled={sending}>
      <legend className="sr-only">Submit as</legend>
      {SUBMIT_CHOICES.map((option) => {
        const refused = ownPullRequest && option.submitAs !== "comment";
        const checked = option.submitAs === submitAs;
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
              <span className="text-xs leading-snug text-text-muted short:hidden">
                {option.hint}
              </span>
            </span>
          </label>
        );
      })}
    </fieldset>
  );
}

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
