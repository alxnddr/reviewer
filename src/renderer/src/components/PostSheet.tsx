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
  useOpenSubmitPanel,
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
        <SubmitPanel view={view} onClose={onClose} />
      ) : (
        <CommentsPanel view={view} onClose={onClose} listRef={listRef} />
      )}
    </>
  );
}

function SubmitPanel({ view, onClose }: { view: PostingView; onClose: () => void }): ReactElement {
  const submission = view.posting.submission;
  if (submission?.phase === "submitted") {
    return (
      <SubmittedPanel
        sessionId={view.sessionId}
        pr={view.pr}
        sentence={submittedSentence(submission.submitAs, submission.comments)}
        onClose={onClose}
      />
    );
  }
  return <SubmitPanelBody view={view} />;
}

function sheetTitle(submitting: boolean, submitted: boolean): string {
  if (!submitting) {
    return "Post to";
  }
  return submitted ? "Review submitted on" : "Submit your review on";
}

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
      {(sheet.pending > 0 || canPostHere) && (
        <DialogFooter className="mx-0 mb-0 items-center border-border px-5 py-3 sm:justify-between">
          <span className="flex items-center gap-2 text-xs text-text-muted">
            {sheet.pending > 0 && (
              <span className="mr-1">{countLabel(sheet.pending, "draft")} pending</span>
            )}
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

function SubmitPanelBody({ view }: { view: PostingView }): ReactElement {
  const { sheet, posting, sessionId } = view;
  const draft = draftFor(
    usePostSheetStore((state) => state.draft),
    sessionId,
  );
  const editDraft = usePostSheetStore((state) => state.editDraft);
  const show = usePostSheetStore((state) => state.show);
  const submitReview = useReviewStore((state) => state.submitReview);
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
  return (
    <>
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto border-t border-border px-5 py-4">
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

type SubmitChoicesProps = {
  submitAs: ReviewSubmission;
  ownPullRequest: boolean;
  sending: boolean;
};

function SubmitChoices({ submitAs, ownPullRequest, sending }: SubmitChoicesProps): ReactElement {
  const editDraft = usePostSheetStore((state) => state.editDraft);
  const chosen = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    chosen.current?.focus();
  }, []);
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
