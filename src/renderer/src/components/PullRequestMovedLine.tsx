import type { ReactElement } from "react";
import { Check, Copy, Download, LoaderCircle } from "lucide-react";
import type { CommitSha } from "../../../shared/git";
import type { PullRequest } from "../../../shared/pull-request";
import type { PullRequestWorktree } from "../../../shared/pull-request-ipc";
import { Button } from "@/components/ui/button";
import { TooltipHint } from "@/components/ui/tooltip";
import { useCopyFeedback } from "@/lib/copy-feedback";
import { refetchFailureMessage } from "@/lib/pull-request-failure-message";
import { fetchWaitsFor, reReviewPrompt, type PullRequestMoved } from "@/lib/pull-request-moved";
import { shortSha } from "@/lib/refs";
import { cn } from "@/lib/utils";
import { refetchKey, usePullRequestStore } from "@/stores/pull-request";
import { useReviewStore } from "@/stores/review";
import { useSettingsStore } from "@/stores/settings";

// The identity block's line for a pull request that moved past the commit its review read
// (`lib/pull-request-moved.ts` decides what it says and offers). A section of its own that reads
// the stores it acts through — the flow's fetch, the re-review template, the review's fetched
// head — because the identity block above it is drawn from props and this line is the one part of
// it with controls that change anything.
//
// The words come first and stand alone: a reader who wants neither action has been told the one
// thing that matters, that the review on screen is of another commit. After a fetch it says so
// again, plainly, because the worktree now holds commits the review never read and nothing else
// on the page has changed to show it. That clause is short on purpose — "Fetched. This review is
// still of 9e2d41c." — so the sentence and Copy re-review prompt share one line at 1280 wide; it
// says nothing about the old commit's place in the history, which a force-push changes.

type PullRequestMovedLineProps = {
  pr: PullRequest;
  moved: PullRequestMoved;
  /** The worktree the session reads, which a re-review prompt names. */
  worktree: PullRequestWorktree | null;
  /** The commit the review read: `{since}`. */
  reviewedHead: CommitSha;
  /** The branch GitHub says the pull request targets: `{base}`. */
  base: string | null;
};

export function PullRequestMovedLine({
  pr,
  moved,
  worktree,
  reviewedHead,
  base,
}: PullRequestMovedLineProps): ReactElement {
  const about = refetchKey(pr);
  const refetch = usePullRequestStore((state) =>
    state.refetch?.about === about ? state.refetch : null,
  );
  const waitsFor = usePullRequestStore((state) =>
    fetchWaitsFor(state.refetch, about, state.busy !== null),
  );
  const fetchNewCommits = usePullRequestStore((state) => state.fetchNewCommits);
  const refreshPullRequestHeads = useReviewStore((state) => state.refreshPullRequestHeads);
  const template = useSettingsStore((state) => state.resolved.pullRequestReReviewPrompt);
  const { copied, confirm } = useCopyFeedback();
  const fetching = refetch?.phase === "fetching";

  const fetch = (target: PullRequestMoved["fetch"]): void => {
    if (target === null) {
      return;
    }
    void fetchNewCommits(pr, target.base).then((done) => {
      if (done) {
        // The review's own record of the fetched head (`prHead`) moved with the fetch.
        void refreshPullRequestHeads(pr);
      }
    });
  };

  const copy = (): void => {
    if (worktree === null) {
      return;
    }
    const prompt = reReviewPrompt(template, pr, worktree, base ?? "", reviewedHead, moved.head);
    // A refused clipboard costs the check, like every copy in the app (`lib/copy-feedback.ts`).
    navigator.clipboard.writeText(prompt).then(confirm, () => {});
  };

  return (
    <div className="flex flex-col gap-1 pl-6 text-xs">
      <p className="flex flex-wrap items-center gap-x-1.5 text-text-muted">
        <span className="select-text">
          {moved.sentence}
          {moved.fetched && (
            <>
              {" "}
              Fetched. This review is still of{" "}
              <code className="font-mono text-foreground">{shortSha(reviewedHead)}</code>.
            </>
          )}
        </span>
        {moved.fetch !== null && (
          <TooltipHint
            content={
              waitsFor ??
              "Fetches the pull request into its worktree, and moves the worktree to the new commits if it holds no work of yours."
            }
            side="bottom"
            align="start"
          >
            <Button
              variant="ghost"
              size="xs"
              // `aria-disabled` while it waits, not `disabled`: a disabled button takes no pointer
              // events, and the tooltip that says what it waits for would never open
              // (`OpenInEditorButton` has the same reason).
              className={cn(
                "h-5 px-1 text-xs text-foreground",
                waitsFor !== null &&
                  "cursor-default opacity-50 hover:bg-transparent hover:text-foreground",
              )}
              disabled={fetching}
              aria-disabled={waitsFor !== null}
              onClick={() => {
                if (waitsFor === null) {
                  fetch(moved.fetch);
                }
              }}
            >
              {fetching ? <LoaderCircle className="animate-spin" /> : <Download />}
              {fetching ? "Fetching…" : "Fetch new commits"}
            </Button>
          </TooltipHint>
        )}
        {moved.reReview && worktree !== null && (
          <TooltipHint
            content="Copies a prompt asking your agent to review what changed since this review. The prompt is yours to edit in Settings."
            side="bottom"
            align="start"
          >
            <Button
              variant="ghost"
              size="xs"
              className="h-5 px-1 text-xs text-foreground"
              onClick={copy}
            >
              {copied ? <Check /> : <Copy />}
              {copied ? "Copied" : "Copy re-review prompt"}
            </Button>
          </TooltipHint>
        )}
      </p>
      {refetch?.phase === "failed" && (
        <p role="status" className="leading-snug text-warning">
          {refetchFailureMessage(refetch.failure)}
        </p>
      )}
    </div>
  );
}
