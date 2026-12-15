import { useEffect, useRef, type ReactElement } from "react";
import { Check, Copy, LoaderCircle, SquareTerminal } from "lucide-react";
import type { CommandTarget } from "../../../shared/agent-command-ipc";
import type { BranchRow } from "../../../shared/local-branches";
import { localBranchKey } from "../../../shared/local-branches-ipc";
import type { QueuePressAction } from "../../../shared/review-queue";
import { CommandRunLine } from "@/components/CommandRunLine";
import { FocusChevron } from "@/components/ReviewFocus";
import { Button } from "@/components/ui/button";
import { TooltipHint } from "@/components/ui/tooltip";
import { copiesPrompt, pressPlan } from "@/lib/agent-command-press";
import { stillRunningHint } from "@/lib/agent-command-words";
import { pressBranch } from "@/lib/branch-press";
import { branchButton, branchPressHint } from "@/lib/branch-rows";
import { useCopyFeedback } from "@/lib/copy-feedback";
import { localPrepareFailureWords } from "@/lib/local-prepare-failure-message";
import { cn } from "@/lib/utils";
import { runForTarget, runIsOut, useAgentCommandStore } from "@/stores/agent-command";
import { useLocalBranchesStore, type BranchOutcome } from "@/stores/local-branches";
import { useReviewStore } from "@/stores/review";

type BranchPress = (row: BranchRow, action: QueuePressAction, focus: string) => Promise<void>;

type OnPress = (action: QueuePressAction, focus: string) => void;

export function useBranchPress(): BranchPress {
  const setOutcome = useLocalBranchesStore((state) => state.setOutcome);
  const refresh = useLocalBranchesStore((state) => state.refresh);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  return async (row, action, focus) => {
    const key = localBranchKey(row.branch.repo, row.branch.name);
    setOutcome(key, { kind: "preparing" });
    const result = await pressBranch({ branch: row.branch, repo: row.repo, action, focus });
    void refresh();
    if (result.kind === "failed") {
      setOutcome(key, { kind: "failed", failure: result.failure });
      return;
    }
    const outcome = { ...result, kind: "prompt", onClipboard: false } as const;
    setOutcome(key, outcome);
    // A prompt that lands after the start tab unmounts must not overwrite a newer clipboard.
    if (copiesPrompt(result.command) && mounted.current) {
      navigator.clipboard.writeText(result.prompt).then(
        () => setOutcome(key, { ...outcome, onClipboard: true }),
        () => {},
      );
    }
  };
}

export function targetOf(row: BranchRow): CommandTarget {
  return { kind: "branch", repo: row.branch.repo, branch: row.branch.name };
}

function pressLabel(preparing: boolean, running: boolean, label: string): string {
  if (preparing) {
    return "Preparing…";
  }
  return running ? "Running…" : label;
}

type BranchButtonViewProps = {
  row: BranchRow;
  outcome: BranchOutcome | null;
  onPress: OnPress;
};

export function BranchButtonView({ row, outcome, onPress }: BranchButtonViewProps): ReactElement {
  const openReviewByPath = useReviewStore((state) => state.openReviewByPath);
  const plan = pressPlan(useAgentCommandStore((state) => state.status));
  const running = useAgentCommandStore((state) =>
    runIsOut(runForTarget(state.runs, targetOf(row))),
  );
  const button = branchButton(row.stage);
  if (button.kind === "open") {
    return (
      <Button
        size="xs"
        variant={button.primary ? "default" : "outline"}
        onClick={() => void openReviewByPath(button.path)}
      >
        {button.label}
      </Button>
    );
  }
  const preparing = outcome?.kind === "preparing";
  const holds = running && plan.kind === "run" ? stillRunningHint(plan.name) : null;
  const press = (
    <TooltipHint content={holds ?? branchPressHint(button.action, plan)} side="top" align="end">
      {/* aria-disabled, not disabled, so the tooltip saying why still opens. */}
      <Button
        size="xs"
        variant={button.quiet ? "ghost" : "outline"}
        className={cn(
          holds !== null && "cursor-default opacity-50",
          !button.quiet && "rounded-r-none",
        )}
        disabled={preparing}
        aria-disabled={holds !== null}
        onClick={() => {
          if (holds === null) {
            onPress(button.action, "");
          }
        }}
      >
        {preparing || running ? (
          <LoaderCircle className="animate-spin" />
        ) : (
          plan.kind === "run" && <SquareTerminal aria-hidden="true" />
        )}
        {pressLabel(preparing, running, button.label)}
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
        size="xs"
        label={button.label}
        disabled={preparing || holds !== null}
        onPress={(focus) => onPress(button.action, focus)}
      />
    </span>
  );
}

type FailedOutcome = Extract<BranchOutcome, { kind: "failed" }>;

function FailedLine({ outcome }: { outcome: FailedOutcome }): ReactElement {
  const words = localPrepareFailureWords(outcome.failure);
  return (
    <p role="status" className="mt-0.5 text-xs leading-relaxed text-text-muted">
      <TooltipHint content={words.path} side="bottom" align="start">
        <span>{words.problem}</span>
      </TooltipHint>
      {words.remedy !== null && ` ${words.remedy}`}
    </p>
  );
}

type PromptOutcome = Extract<BranchOutcome, { kind: "prompt" }>;

function RunLine({
  outcome,
  target,
}: {
  outcome: PromptOutcome | null;
  target: CommandTarget;
}): ReactElement {
  return (
    <>
      <CommandRunLine
        target={target}
        press={outcome?.command ?? null}
        onClipboard={outcome?.onClipboard ?? false}
        prompt={outcome?.prompt ?? null}
        className="mt-0.5"
      />
      {outcome !== null && outcome.historyNotice !== null && (
        <p className="text-xs text-text-muted">{outcome.historyNotice}</p>
      )}
    </>
  );
}

type BranchOutcomeViewProps = {
  outcome: BranchOutcome | null;
  target: CommandTarget;
};

export function BranchOutcomeView({
  outcome,
  target,
}: BranchOutcomeViewProps): ReactElement | null {
  if (outcome?.kind === "preparing") {
    return null;
  }
  if (outcome?.kind === "failed") {
    return <FailedLine outcome={outcome} />;
  }
  if (outcome?.kind === "prompt" && outcome.command.kind === "none") {
    return (
      <PromptCopiedLine
        prompt={outcome.prompt}
        onClipboard={outcome.onClipboard}
        notice={outcome.historyNotice}
      />
    );
  }
  return <RunLine outcome={outcome} target={target} />;
}

type PromptCopiedLineProps = {
  prompt: string;
  onClipboard: boolean;
  notice: string | null;
};

function PromptCopiedLine({ prompt, onClipboard, notice }: PromptCopiedLineProps): ReactElement {
  const { copied, confirm } = useCopyFeedback();
  return (
    <p role="status" className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-text-muted">
      <span>{onClipboard ? "Prompt copied. Paste it to your agent." : "The prompt is ready."}</span>
      <button
        type="button"
        onClick={() => void navigator.clipboard.writeText(prompt).then(confirm, () => {})}
        className="inline-flex items-center gap-1 rounded-sm text-text-muted underline decoration-text-faint underline-offset-2 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
      >
        {copied ? (
          <Check aria-hidden="true" className="size-3" />
        ) : (
          <Copy aria-hidden="true" className="size-3" />
        )}
        {onClipboard ? "Copy again" : "Copy"}
      </button>
      {notice !== null && <span className="basis-full">{notice}</span>}
    </p>
  );
}
