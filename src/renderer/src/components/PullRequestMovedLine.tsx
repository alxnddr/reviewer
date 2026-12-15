import { useState, type ReactElement } from "react";
import { Check, LoaderCircle, SquareTerminal, TriangleAlert } from "lucide-react";
import { pullRequestTarget } from "../../../shared/agent-command-ipc";
import type { CommitSha } from "../../../shared/git";
import type { PullRequest } from "../../../shared/pull-request";
import type { PullRequestBase } from "../../../shared/pull-request-ipc";
import { CommandRunLine } from "@/components/CommandRunLine";
import { Button } from "@/components/ui/button";
import { WARNING_CALLOUT } from "@/components/ui/surface";
import { TooltipHint } from "@/components/ui/tooltip";
import { copiesPrompt, pressPlan, type PressPlan } from "@/lib/agent-command-press";
import { calloutRunHint, stillRunningHint } from "@/lib/agent-command-words";
import { useCopyFeedback } from "@/lib/copy-feedback";
import { refetchFailureWords } from "@/lib/pull-request-failure-message";
import { fetchWaitsFor, type PullRequestMoved } from "@/lib/pull-request-moved";
import { shortSha } from "@/lib/refs";
import { pressReview } from "@/lib/review-press";
import { cn } from "@/lib/utils";
import { runFor, runIsOut, useAgentCommandStore, type PressCommand } from "@/stores/agent-command";
import { refetchKey, usePullRequestStore } from "@/stores/pull-request";

// The pull request block's callout for a pull request that moved past the commit its review read
// (`lib/pull-request-moved.ts` decides what it says and offers). A warning box: the review on
// screen is of another commit. Its one action is Re-review, the start tab row's own press
// (`lib/review-press.ts`): fetch the new commits, write the history, then hand the agent the
// re-review prompt, copied or run with the reader's command. How the run goes is the line under it.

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
  /** The commit the review read: `{since}`. */
  reviewedHead: CommitSha;
  /** GitHub's title and author, the values a run of the reader's command is handed. */
  title: string;
  author: string | null;
};

export function PullRequestMovedLine({
  pr,
  moved,
  reviewedHead,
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
  const { copied, confirm } = useCopyFeedback();
  const [preparing, setPreparing] = useState(false);
  // The status is selected and the plan derived here: a selector that builds an object would hand
  // React a new snapshot on every read, which loops.
  const plan = pressPlan(useAgentCommandStore((state) => state.status));
  const running = useAgentCommandStore((state) => runIsOut(runFor(state.runs, pr)));
  // The last press here: what became of the command, the prompt it built, whether it was copied,
  // and what its history came to.
  const [press, setPress] = useState<{
    command: PressCommand;
    prompt: string;
    onClipboard: boolean;
    historyNotice: string | null;
  } | null>(null);
  const fetching = refetch?.phase === "fetching";
  const busy = fetching || preparing;
  const holds = waitsFor ?? (running && plan.kind === "run" ? stillRunningHint(plan.name) : null);

  const reReview = async (target: { base: PullRequestBase }): Promise<void> => {
    const result = await pressReview(
      { pr, action: { kind: "reReview", since: reviewedHead }, base: target.base, title, author },
      () => setPreparing(true),
    );
    setPreparing(false);
    if (result.kind !== "prompt") {
      return;
    }
    const pressed = { ...result, onClipboard: false };
    setPress(pressed);
    if (!copiesPrompt(result.command)) {
      return;
    }
    // A refused clipboard costs the check, like every copy in the app (`lib/copy-feedback.ts`).
    navigator.clipboard.writeText(result.prompt).then(
      () => {
        confirm();
        setPress({ ...pressed, onClipboard: true });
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
      {moved.reReview !== null && (
        <TooltipHint content={holds ?? reReviewHint(plan)} side="bottom" align="start">
          <Button
            variant="outline"
            size="xs"
            // `aria-disabled` while it waits, not `disabled`: a disabled button takes no pointer
            // events, and the tooltip that says what it waits for would never open.
            className={cn("ml-auto", holds !== null && !busy && "cursor-default opacity-50")}
            disabled={busy}
            aria-disabled={holds !== null}
            onClick={() => {
              if (holds === null && moved.reReview !== null) {
                void reReview(moved.reReview);
              }
            }}
          >
            {reReviewGlyph(plan, busy || running, copied)}
            {reReviewLabel(fetching, preparing, running, copied)}
          </Button>
        </TooltipHint>
      )}
      {moved.reReview !== null && (
        <CommandRunLine
          target={pullRequestTarget(pr)}
          press={press?.command ?? null}
          onClipboard={press?.onClipboard ?? false}
          prompt={press?.prompt ?? null}
          className="basis-full"
        />
      )}
      {press !== null && press.historyNotice !== null && (
        <p role="status" className="basis-full text-xs text-text-muted">
          {press.historyNotice}
        </p>
      )}
    </div>
  );
}

/** The re-review button's glyph: busy while it fetches, prepares or the last run is out, a check
 * once copied, else the terminal when it runs the reader's command. */
function reReviewGlyph(plan: PressPlan, busy: boolean, copied: boolean): ReactElement | null {
  if (busy) {
    return <LoaderCircle className="animate-spin" />;
  }
  if (copied) {
    return <Check />;
  }
  return plan.kind === "run" ? <SquareTerminal /> : null;
}

function reReviewLabel(
  fetching: boolean,
  preparing: boolean,
  running: boolean,
  copied: boolean,
): string {
  if (fetching) {
    return "Fetching…";
  }
  if (preparing) {
    return "Preparing…";
  }
  if (running) {
    return "Running…";
  }
  return copied ? "Prompt copied" : "Re-review";
}

function reReviewHint(plan: PressPlan): string {
  return plan.kind === "copy"
    ? "Fetches the new commits into the pull request's worktree and copies a prompt asking your agent to review what changed since this review."
    : calloutRunHint(plan);
}
