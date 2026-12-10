import { useState, type ReactElement } from "react";
import { Check, Copy, Download, LoaderCircle, SquareTerminal, TriangleAlert } from "lucide-react";
import type { CommitSha } from "../../../shared/git";
import type { PullRequest } from "../../../shared/pull-request";
import type { PullRequestWorktree } from "../../../shared/pull-request-ipc";
import { CommandRunLine } from "@/components/CommandRunLine";
import { Button } from "@/components/ui/button";
import { WARNING_CALLOUT } from "@/components/ui/surface";
import { TooltipHint } from "@/components/ui/tooltip";
import {
  copiesPrompt,
  pressCommand,
  pressPlan,
  runRequest,
  type PressPlan,
} from "@/lib/agent-command-press";
import { calloutRunHint, stillRunningHint } from "@/lib/agent-command-words";
import { useCopyFeedback } from "@/lib/copy-feedback";
import { refetchFailureWords } from "@/lib/pull-request-failure-message";
import { fetchWaitsFor, type PullRequestMoved } from "@/lib/pull-request-moved";
import { reReviewPrompt } from "@/lib/pull-request-prompt";
import { shortSha } from "@/lib/refs";
import { cn } from "@/lib/utils";
import { runFor, runIsOut, useAgentCommandStore, type PressCommand } from "@/stores/agent-command";
import {
  promptHistoryFor,
  refetchKey,
  usePullRequestStore,
  validBase,
} from "@/stores/pull-request";
import { useReviewStore } from "@/stores/review";
import { useSettingsStore } from "@/stores/settings";

// The pull request block's callout for a pull request that moved past the commit its review read
// (`lib/pull-request-moved.ts` decides what it says and offers). A section of its own that reads
// the stores it acts through — the flow's fetch, the re-review template, the review's fetched
// head — because the block around it is drawn from props and this is the one part of it with
// controls that change anything.
//
// A callout, not a line: it is the only safety signal on the page — the review on screen is of
// another commit — and drawn as one more muted line it read as metadata. So it is a warning box,
// with the words first and standing alone, and its one action pushed to the right while it fits,
// wrapping under the words rather than shrinking at the minimum window. After a fetch it says
// plainly that the worktree has the new commits and the review is still of the old one, because
// nothing else on the page has changed to show it; it says nothing about the old commit's place in
// the history, which a force-push changes. A refused fetch replaces the words in the same box, the
// worktree's path only in its tooltip (`refetchFailureWords`). Every word in the box, in every
// state, is the normal foreground, and the warning glyph alone carries the colour: a problem drawn
// in amber beside a remedy in the normal colour read as two messages of different weight.
//
// Copy re-review prompt writes the pull request's history first (`promptHistoryFor`) and names it
// in the prompt; the button spins while it is written. When it cannot be written the prompt is
// copied all the same, saying there is no history, and one muted line under the words says so.
//
// With the reader's command saved, the button is Re-review with the terminal glyph and runs the
// command instead of copying (`lib/agent-command-press.ts`, the queue's and the dialog's rule),
// because "Copy re-review prompt" would say less than the press does; how the run goes is the line
// under the callout (`CommandRunLine`), and a run main refuses falls back to the copy.

/** The callout's frame: the held row (`MovedRowHeld`) wears it too, so it is the same height. */
const CALLOUT_CLASS =
  "mt-3 flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-md border px-3 py-2 text-sm leading-5";

/** The callout's row held, empty, while the compare that words it is on its way, so the agent's
 * title does not drop when it lands. */
export function MovedRowHeld(): ReactElement {
  return (
    <div aria-hidden="true" className={cn(CALLOUT_CLASS, "border-transparent")}>
      <span className="h-6" />
    </div>
  );
}

type PullRequestMovedLineProps = {
  pr: PullRequest;
  moved: PullRequestMoved;
  /** The worktree the session reads, which a re-review prompt names. */
  worktree: PullRequestWorktree | null;
  /** The commit the review read: `{since}`. */
  reviewedHead: CommitSha;
  /** The branch GitHub says the pull request targets: `{base}`. */
  base: string | null;
  /** GitHub's title and author, the values a run of the reader's command is handed. */
  title: string;
  author: string | null;
};

export function PullRequestMovedLine({
  pr,
  moved,
  worktree,
  reviewedHead,
  base,
  title,
  author,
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
  // The history is written between the click and the copy (`promptHistoryFor`).
  const [copying, setCopying] = useState(false);
  // What the last copy's history came to, said under the words when the file could not be written.
  const [historyNotice, setHistoryNotice] = useState<string | null>(null);
  // The status is selected and the plan derived here: a selector that builds an object would hand
  // React a new snapshot on every read, which loops.
  const plan = pressPlan(useAgentCommandStore((state) => state.status));
  const runCommand = useAgentCommandStore((state) => state.run);
  const running = useAgentCommandStore((state) => runIsOut(runFor(state.runs, pr)));
  // The last press here: what became of the command, the prompt it built, whether it was copied.
  const [press, setPress] = useState<{
    command: PressCommand;
    prompt: string;
    onClipboard: boolean;
  } | null>(null);
  const fetching = refetch?.phase === "fetching";

  const fetch = (target: PullRequestMoved["fetch"]): void => {
    if (target === null) {
      return;
    }
    void fetchNewCommits(pr, target.base).then((answer) => {
      if (answer.kind === "fetched") {
        // The review's own record of the fetched head (`prHead`) moved with the fetch.
        void refreshPullRequestHeads(pr);
      }
    });
  };

  const copy = async (): Promise<void> => {
    if (worktree === null || copying) {
      return;
    }
    setCopying(true);
    const history = await promptHistoryFor(pr);
    setHistoryNotice(history.notice);
    setCopying(false);
    const prompt = reReviewPrompt(template, pr, {
      worktree: worktree.path,
      base: base ?? "",
      since: reviewedHead,
      head: moved.head,
      history: history.value,
    });
    // The reader's command runs instead of the copy when one is saved, and a refused run falls
    // back to it (`lib/agent-command-press.ts`). No base GitHub named is no run: main needs one.
    const branch = validBase(base ?? "");
    const command =
      branch === null
        ? ({ kind: "none" } as const)
        : await pressCommand(
            pressPlan(useAgentCommandStore.getState().status),
            runRequest({
              pr,
              action: { kind: "reReview", since: reviewedHead },
              base: branch,
              head: moved.head,
              title,
              author,
              prompt,
            }),
            runCommand,
          );
    setPress({ command, prompt, onClipboard: false });
    if (!copiesPrompt(command)) {
      return;
    }
    // A refused clipboard costs the check, like every copy in the app (`lib/copy-feedback.ts`).
    navigator.clipboard.writeText(prompt).then(
      () => {
        confirm();
        setPress({ command, prompt, onClipboard: true });
      },
      () => {},
    );
  };

  const failure = refetch?.phase === "failed" ? refetchFailureWords(refetch.failure, pr) : null;

  return (
    <div
      role={failure === null ? undefined : "status"}
      className={cn(CALLOUT_CLASS, WARNING_CALLOUT)}
    >
      <span className="flex min-w-0 items-start gap-2 py-0.5">
        <TriangleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-warning" />
        {failure === null ? (
          <span className="select-text">
            {moved.fetched ? (
              <>
                The worktree now has the new commits. This review is still of{" "}
                <code className="font-mono text-[0.8125rem]">{shortSha(reviewedHead)}</code>.
              </>
            ) : (
              moved.sentence
            )}
          </span>
        ) : (
          <span className="select-text">
            <TooltipHint content={failure.path} side="bottom" align="start">
              <span>{failure.problem}</span>
            </TooltipHint>
            {failure.remedy !== null && ` ${failure.remedy}`}
          </span>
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
            variant="outline"
            size="xs"
            // `aria-disabled` while it waits, not `disabled`: a disabled button takes no pointer
            // events, and the tooltip that says what it waits for would never open
            // (`OpenInEditorButton` has the same reason).
            className={cn(
              "ml-auto",
              waitsFor !== null && "cursor-default opacity-50 hover:bg-background",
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
        <TooltipHint content={reReviewHint(plan, running)} side="bottom" align="start">
          <Button
            variant="outline"
            size="xs"
            // `aria-disabled` while the last run is out, for the tooltip's reason above.
            className={cn("ml-auto", running && !copying && "cursor-default opacity-50")}
            disabled={copying}
            aria-disabled={running}
            onClick={() => {
              if (!running) {
                void copy();
              }
            }}
          >
            {reReviewGlyph(plan, copying || running, copied)}
            {reReviewLabel(plan, copied, running)}
          </Button>
        </TooltipHint>
      )}
      {moved.reReview && (
        <CommandRunLine
          pr={pr}
          press={press?.command ?? null}
          onClipboard={press?.onClipboard ?? false}
          prompt={press?.prompt ?? null}
          className="basis-full"
        />
      )}
      {historyNotice !== null && moved.reReview && (
        <p role="status" className="basis-full text-xs text-text-muted">
          {historyNotice}
        </p>
      )}
    </div>
  );
}

/** The re-review button's glyph: busy while the history is written or the last run is out, a
 * check once copied, else the terminal when it runs the reader's command. */
function reReviewGlyph(plan: PressPlan, busy: boolean, copied: boolean): ReactElement {
  if (busy) {
    return <LoaderCircle className="animate-spin" />;
  }
  if (copied) {
    return <Check />;
  }
  return plan.kind === "run" ? <SquareTerminal /> : <Copy />;
}

/** "Re-review" while the press runs the reader's command (the old label would say less than the
 * press does), else the copy's words. */
function reReviewLabel(plan: PressPlan, copied: boolean, running: boolean): string {
  if (running) {
    return "Running…";
  }
  if (copied) {
    return "Copied";
  }
  return plan.kind === "run" ? "Re-review" : "Copy re-review prompt";
}

function reReviewHint(plan: PressPlan, running: boolean): string {
  if (plan.kind === "copy") {
    return "Copies a prompt asking your agent to review what changed since this review. The prompt is yours to edit in Settings.";
  }
  return running ? stillRunningHint(plan.name) : calloutRunHint(plan);
}
