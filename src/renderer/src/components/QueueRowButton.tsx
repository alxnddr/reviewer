import { pullRequestKey } from "../../../shared/pull-request";
import { type ReactElement } from "react";
import { ExternalLink, LoaderCircle, SquareTerminal } from "lucide-react";
import type { QueueRow } from "../../../shared/review-queue";
import { Button } from "@/components/ui/button";
import { TooltipHint } from "@/components/ui/tooltip";
import { type PressPlan, usePressPlan } from "@/lib/agent-command-press";
import { queueRunHint, stillRunningHint } from "@/lib/agent-command-words";
import { FocusChevron } from "@/components/ReviewFocus";
import { openFilesPageOnGitHub } from "@/lib/open-on-github";
import { fetchWaitsFor } from "@/lib/pull-request-moved";
import { type QueueAction, type StageButton } from "@/lib/review-queue";
import { cn } from "@/lib/utils";
import { runFor, runIsOut, useAgentCommandStore } from "@/stores/agent-command";
import { usePullRequestStore } from "@/stores/pull-request";
import { useReviewStore } from "@/stores/review";
import { type RowOutcome } from "@/stores/review-queue";

export function RowButton({
  button,
  row,
  outcome,
  onPress,
}: {
  button: StageButton;
  row: QueueRow;
  outcome: RowOutcome | null;
  onPress: (action: QueueAction, focus?: string) => void;
}): ReactElement {
  const openReviewByPath = useReviewStore((state) => state.openReviewByPath);
  switch (button.kind) {
    case "open":
      return (
        <Button
          size="sm"
          variant={button.primary ? "default" : "outline"}
          data-row-primary
          onClick={() => void openReviewByPath(button.path)}
        >
          {button.label}
        </Button>
      );
    case "finish":
      return (
        <Button
          size="sm"
          variant="outline"
          data-row-primary
          onClick={() => openFilesPageOnGitHub(row.item.pullRequest)}
        >
          {button.label}
          <ExternalLink aria-hidden="true" />
        </Button>
      );
    case "press":
      return <PressButton button={button} row={row} outcome={outcome} onPress={onPress} />;
  }
}

type PressState = {
  fetching: boolean;
  preparing: boolean;
  plan: PressPlan;
  running: boolean;
  holds: string | null;
};

function usePressState(row: QueueRow, outcome: RowOutcome | null): PressState {
  const pr = row.item.pullRequest;
  const about = pullRequestKey(pr);
  const fetching = usePullRequestStore(
    (state) => state.refetch?.phase === "fetching" && state.refetch.about === about,
  );
  const waitsFor = usePullRequestStore((state) =>
    fetchWaitsFor(state.refetch, about, state.busy !== null),
  );
  const plan = usePressPlan();
  const running = useAgentCommandStore((state) => runIsOut(runFor(state.runs, pr)));
  const holds = waitsFor ?? (running && plan.kind === "run" ? stillRunningHint(plan.name) : null);
  return { fetching, preparing: outcome?.kind === "preparing", plan, running, holds };
}

function PressButton({
  button,
  row,
  outcome,
  onPress,
}: {
  button: StageButton & { kind: "press" };
  row: QueueRow;
  outcome: RowOutcome | null;
  onPress: (action: QueueAction, focus?: string) => void;
}): ReactElement {
  const { fetching, preparing, plan, running, holds } = usePressState(row, outcome);
  const busy = fetching || preparing;
  const press = (
    <TooltipHint content={holds ?? pressHint(button.action, plan)} side="top" align="end">
      <Button
        size="sm"
        variant={button.quiet ? "ghost" : "outline"}
        className={cn(
          holds !== null && !busy && "cursor-default opacity-50",
          !button.quiet && "rounded-r-none",
        )}
        disabled={busy}
        // aria-disabled, not disabled: a disabled button gets no pointer events, so its tooltip never opens.
        aria-disabled={holds !== null}
        data-row-primary
        onClick={() => {
          if (holds === null) {
            onPress(button.action);
          }
        }}
      >
        {busy || running ? (
          <LoaderCircle className="animate-spin" />
        ) : (
          plan.kind === "run" && <SquareTerminal aria-hidden="true" />
        )}
        {busyLabel(fetching, preparing, running) ?? button.label}
      </Button>
    </TooltipHint>
  );
  if (button.quiet) {
    return press;
  }
  return (
    <span className="inline-flex">
      {press}
      <FocusChevron
        label={button.label}
        disabled={busy || holds !== null}
        onPress={(focus) => onPress(button.action, focus)}
      />
    </span>
  );
}

function busyLabel(fetching: boolean, preparing: boolean, running: boolean): string | null {
  if (fetching) {
    return "Fetching…";
  }
  if (preparing) {
    return "Preparing…";
  }
  return running ? "Running…" : null;
}

function pressHint(action: QueueAction, plan: PressPlan): string {
  if (plan.kind === "run") {
    return queueRunHint(action.kind, plan);
  }
  switch (action.kind) {
    case "review":
      return "Fetches the pull request into its worktree and copies a prompt for your agent to review it.";
    case "reReview":
      return "Fetches the new commits into the pull request's worktree and copies a prompt for your agent to review what changed since your review.";
  }
}
