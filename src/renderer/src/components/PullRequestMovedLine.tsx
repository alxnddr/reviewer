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
import { refetchKey, usePullRequestStore, type RefetchState } from "@/stores/pull-request";

const CALLOUT_CLASS =
  "mt-3 flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-md border px-3 py-2 text-sm leading-5";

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
  reviewedHead: CommitSha;
  title: string;
  author: string | null;
};

type MovedPress = {
  command: PressCommand;
  prompt: string;
  onClipboard: boolean;
  historyNotice: string | null;
};

type ReReviewPress = {
  press: MovedPress | null;
  preparing: boolean;
  copied: boolean;
  reReview: (target: { base: PullRequestBase }) => Promise<void>;
};

type LabelState = { fetching: boolean; preparing: boolean; running: boolean; copied: boolean };

type RefetchWords = ReturnType<typeof refetchFailureWords>;

function useReReviewPress({
  pr,
  reviewedHead,
  title,
  author,
}: Omit<PullRequestMovedLineProps, "moved">): ReReviewPress {
  const { copied, confirm } = useCopyFeedback();
  const [preparing, setPreparing] = useState(false);
  const [press, setPress] = useState<MovedPress | null>(null);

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
    navigator.clipboard.writeText(result.prompt).then(
      () => {
        confirm();
        setPress({ ...pressed, onClipboard: true });
      },
      () => {},
    );
  };

  return { press, preparing, copied, reReview };
}

function useRefetch(pr: PullRequest): RefetchState {
  const about = refetchKey(pr);
  return usePullRequestStore((state) => (state.refetch?.about === about ? state.refetch : null));
}

export function PullRequestMovedLine(props: PullRequestMovedLineProps): ReactElement {
  const { pr, moved, reviewedHead } = props;
  const refetch = useRefetch(pr);
  const failure = refetch?.phase === "failed" ? refetchFailureWords(refetch.failure, pr) : null;
  return (
    <div
      role={failure === null ? undefined : "status"}
      className={cn(CALLOUT_CLASS, WARNING_CALLOUT)}
    >
      <span className="flex min-w-0 items-start gap-2 py-0.5">
        <TriangleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-warning" />
        <MovedMessage moved={moved} reviewedHead={reviewedHead} failure={failure} />
      </span>
      <ReReviewControls {...props} />
    </div>
  );
}

function ReReviewControls(props: PullRequestMovedLineProps): ReactElement {
  const { pr, moved } = props;
  const fetching = useRefetch(pr)?.phase === "fetching";
  const { press, preparing, copied, reReview } = useReReviewPress(props);
  return (
    <>
      {moved.reReview !== null && (
        <ReReviewButton
          pr={pr}
          state={{ fetching, preparing, copied }}
          onPress={() => {
            if (moved.reReview !== null) {
              void reReview(moved.reReview);
            }
          }}
        />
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
    </>
  );
}

type ReReviewButtonProps = {
  pr: PullRequest;
  state: Omit<LabelState, "running">;
  onPress: () => void;
};

function ReReviewButton({ pr, state, onPress }: ReReviewButtonProps): ReactElement {
  const about = refetchKey(pr);
  const waitsFor = usePullRequestStore((store) =>
    fetchWaitsFor(store.refetch, about, store.busy !== null),
  );
  const plan = pressPlan(useAgentCommandStore((store) => store.status));
  const running = useAgentCommandStore((store) => runIsOut(runFor(store.runs, pr)));
  const busy = state.fetching || state.preparing;
  const holds = waitsFor ?? (running && plan.kind === "run" ? stillRunningHint(plan.name) : null);
  return (
    <TooltipHint content={holds ?? reReviewHint(plan)} side="bottom" align="start">
      <Button
        variant="outline"
        size="xs"
        className={cn("ml-auto", holds !== null && !busy && "cursor-default opacity-50")}
        disabled={busy}
        // aria-disabled, not disabled: a disabled button gets no pointer events, so its tooltip never opens.
        aria-disabled={holds !== null}
        onClick={() => {
          if (holds === null) {
            onPress();
          }
        }}
      >
        {reReviewGlyph(plan, busy || running, state.copied)}
        {reReviewLabel({ ...state, running })}
      </Button>
    </TooltipHint>
  );
}

type MovedMessageProps = {
  moved: PullRequestMoved;
  reviewedHead: CommitSha;
  failure: RefetchWords | null;
};

function MovedMessage({ moved, reviewedHead, failure }: MovedMessageProps): ReactElement {
  if (failure !== null) {
    return (
      <span className="select-text">
        <TooltipHint content={failure.path} side="bottom" align="start">
          <span>{failure.problem}</span>
        </TooltipHint>
        {failure.remedy !== null && ` ${failure.remedy}`}
      </span>
    );
  }
  return (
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
  );
}

function reReviewGlyph(plan: PressPlan, busy: boolean, copied: boolean): ReactElement | null {
  if (busy) {
    return <LoaderCircle className="animate-spin" />;
  }
  if (copied) {
    return <Check />;
  }
  return plan.kind === "run" ? <SquareTerminal /> : null;
}

function reReviewLabel({ fetching, preparing, running, copied }: LabelState): string {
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
