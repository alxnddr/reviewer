import { type ReactElement, type ComponentProps } from "react";
import { Check, Copy, LoaderCircle } from "lucide-react";
import { pullRequestTarget } from "../../../shared/agent-command-ipc";
import { pullRequestUrl, type PullRequest } from "../../../shared/pull-request";
import type { QueueRow } from "../../../shared/review-queue";
import { ARCHIVABLE, ArchiveButton, UNDER_ARCHIVE, UnarchiveButton } from "@/components/Archive";
import { Avatar } from "@/components/Avatar";
import { CommandRunLine } from "@/components/CommandRunLine";
import { ReadRing } from "@/components/ReadRing";
import { TooltipHint } from "@/components/ui/tooltip";
import { useCopyFeedback } from "@/lib/copy-feedback";
import { pastedLine, type PullRequestState } from "@/lib/pasted-pull-request";
import { refetchFailureWords } from "@/lib/pull-request-failure-message";
import { openPullRequestHint } from "@/lib/pull-request-names";
import { NEW_MARK_HINT } from "@/lib/queue-watch-words";
import { absoluteTime, shortAge } from "@/lib/relative-time";
import { stageButton, stageLine, type QueueAction, type StageLine } from "@/lib/review-queue";
import { cn } from "@/lib/utils";
import { RowButton } from "@/components/QueueRowButton";
import { refetchKey } from "@/stores/pull-request";
import { type RowOutcome } from "@/stores/review-queue";

export function queueRowId(key: string): string {
  return `queue-row:${key}`;
}

type QueueRowViewProps = {
  row: QueueRow;
  now: Date;
  outcome: RowOutcome | null;
  marked: boolean;
  inStack: boolean;
  pastedState?: PullRequestState | null;
  onPress: (action: QueueAction, focus?: string) => void;
  onArchive?: () => void;
};

export function QueueRowView({
  row,
  now,
  outcome,
  marked,
  inStack,
  pastedState = null,
  onPress,
  onArchive,
}: QueueRowViewProps): ReactElement {
  const { item, stage } = row;
  const stack = item.stack ?? null;
  const pr = item.pullRequest;
  const about = refetchKey(pr);
  const line =
    pastedState === null
      ? stageLine(stage, now.getTime())
      : pastedLine(stage, pastedState, now.getTime());
  const button = stageButton(stage);

  return (
    <div
      id={queueRowId(about)}
      className={cn(
        "relative -mx-2.5 grid grid-cols-[1fr_auto] gap-x-3.5 gap-y-0.5 rounded-lg px-2.5 py-2 hover:bg-muted/80",
        ARCHIVABLE,
      )}
    >
      <TooltipHint content={item.title} whenTruncated side="top" align="start">
        <span
          data-row-title
          className={cn(
            "min-w-0 truncate text-sm leading-5 text-foreground",
            stage.kind === "ready" && "font-semibold",
          )}
        >
          {inStack && stack !== null && (
            <span className="mr-2 text-text-faint tabular-nums">{stack.position}</span>
          )}
          {item.title}
        </span>
      </TooltipHint>
      <span className="flex items-center justify-end gap-2 text-xs text-text-faint tabular-nums">
        {marked && (
          <TooltipHint content={NEW_MARK_HINT} side="top" align="end">
            <span className="font-medium text-muted-foreground">New</span>
          </TooltipHint>
        )}
        {pastedState === null && (
          <span
            title={absoluteTime(item.updatedAt)}
            className={cn(onArchive !== undefined && UNDER_ARCHIVE)}
          >
            {shortAge(item.updatedAt, now)}
          </span>
        )}
      </span>
      <RowMeta row={row} inStack={inStack} line={line} />
      <span className="col-start-2 row-start-2 self-center justify-self-end">
        {button !== null && (
          <RowButton button={button} row={row} outcome={outcome} onPress={onPress} />
        )}
      </span>
      <div className="col-span-2">
        <RowOutcomeView outcome={outcome} pr={pr} />
      </div>
      {onArchive !== undefined && (
        <ArchiveButton onArchive={onArchive} className="absolute top-1.5 right-1.5" />
      )}
    </div>
  );
}

export function ArchivedQueueRow({
  row,
  onUnarchive,
}: {
  row: QueueRow;
  onUnarchive: () => void;
}): ReactElement {
  const { item } = row;
  const pr = item.pullRequest;
  return (
    <div className="-mx-2.5 grid grid-cols-[1fr_auto] items-center gap-x-3.5 rounded-lg px-2.5 py-1.5">
      <span className="flex min-w-0 flex-col">
        <TooltipHint content={item.title} whenTruncated side="top" align="start">
          <span className="min-w-0 truncate text-sm leading-5 text-text-muted">{item.title}</span>
        </TooltipHint>
        <span className="flex min-w-0 gap-x-3 text-xs text-text-faint">
          <PullRequestNameLink pr={pr} startRow={false} />
          {item.author !== null && <span className="min-w-0 truncate">{item.author}</span>}
        </span>
      </span>
      <UnarchiveButton onUnarchive={onUnarchive} />
    </div>
  );
}

function StateWords({ line, stage }: { line: StageLine; stage: QueueRow["stage"] }): ReactElement {
  return (
    <>
      <span className="inline-flex shrink-0 items-center gap-1.5">
        {line.mark === "spinner" && (
          <LoaderCircle aria-hidden="true" className="size-3 animate-spin" />
        )}
        {line.mark === "ring" && stage.kind === "reading" && (
          <ReadRing tally={{ read: stage.read, total: stage.total }} />
        )}
        {line.text}
      </span>
      {line.detail !== null && <span className="shrink-0 text-text-faint">{line.detail}</span>}
    </>
  );
}

type PromptOutcome = Extract<RowOutcome, { kind: "prompt" }>;

type RunLineProps = Pick<ComponentProps<typeof CommandRunLine>, "press" | "onClipboard" | "prompt">;

function runLineProps(outcome: PromptOutcome | null): RunLineProps {
  if (outcome === null) {
    return { press: null, onClipboard: false, prompt: null };
  }
  return { press: outcome.command, onClipboard: outcome.onClipboard, prompt: outcome.prompt };
}

function RowOutcomeView({
  outcome,
  pr,
}: {
  outcome: RowOutcome | null;
  pr: PullRequest;
}): ReactElement | null {
  if (outcome?.kind === "preparing") {
    return null;
  }
  if (outcome !== null && (outcome.kind === "failed" || outcome.command.kind === "none")) {
    return <RowOutcomeLine outcome={outcome} pr={pr} />;
  }
  return (
    <>
      <CommandRunLine target={pullRequestTarget(pr)} {...runLineProps(outcome)} />
      {outcome !== null && outcome.historyNotice !== null && (
        <p className="text-xs text-text-muted">{outcome.historyNotice}</p>
      )}
    </>
  );
}

function RowOutcomeLine({
  outcome,
  pr,
}: {
  outcome: Exclude<RowOutcome, { kind: "preparing" }>;
  pr: PullRequest;
}): ReactElement {
  const { copied, confirm } = useCopyFeedback();
  if (outcome.kind === "failed") {
    const words = refetchFailureWords(outcome.failure, pr);
    return (
      <p role="status" className="mt-1 text-xs leading-relaxed text-text-muted">
        <TooltipHint content={words.path} side="bottom" align="start">
          <span>{words.problem}</span>
        </TooltipHint>
        {words.remedy !== null && ` ${words.remedy}`}
      </p>
    );
  }
  const copy = (): void => {
    navigator.clipboard.writeText(outcome.prompt).then(confirm, () => {});
  };
  return (
    <p role="status" className="mt-1 flex flex-wrap items-center gap-x-2 text-xs text-text-muted">
      <span>
        {outcome.onClipboard
          ? "Prompt copied. Paste it to your agent."
          : "The prompt is ready. Copy it for your agent."}
      </span>
      <button
        type="button"
        onClick={copy}
        className="inline-flex items-center gap-1 rounded-sm text-text-muted underline decoration-text-faint underline-offset-2 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
      >
        {copied ? (
          <Check aria-hidden="true" className="size-3" />
        ) : (
          <Copy aria-hidden="true" className="size-3" />
        )}
        {outcome.onClipboard ? "Copy again" : "Copy"}
      </button>
      {outcome.historyNotice !== null && (
        <span className="basis-full">{outcome.historyNotice}</span>
      )}
    </p>
  );
}

function PullRequestNameLink({
  pr,
  startRow,
}: {
  pr: PullRequest;
  startRow: boolean;
}): ReactElement {
  const hint = openPullRequestHint(pr);
  return (
    <TooltipHint content={hint} side="top" align="start">
      <a
        data-start-row={startRow ? true : undefined}
        href={pullRequestUrl(pr)}
        aria-label={hint}
        className="inline-flex min-w-0 shrink items-center rounded-sm outline-none hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring"
      >
        <span className="min-w-0 truncate">{`${pr.owner}/${pr.repo}`}</span>
        <span className="shrink-0">&nbsp;#{pr.number}</span>
      </a>
    </TooltipHint>
  );
}

function RowMeta({
  row,
  inStack,
  line,
}: {
  row: QueueRow;
  inStack: boolean;
  line: StageLine;
}): ReactElement {
  const { item, stage } = row;
  const stack = item.stack ?? null;
  const pr = item.pullRequest;
  return (
    <span className="col-start-1 flex min-w-0 items-center gap-x-3 overflow-hidden text-xs whitespace-nowrap text-muted-foreground">
      <PullRequestNameLink pr={pr} startRow />
      {item.author !== null && (
        <span className="flex min-w-0 shrink-[100] items-center gap-1.5 text-text-faint">
          <Avatar key={item.avatar ?? ""} src={item.avatar} />
          <span className="min-w-0 truncate">{item.author}</span>
        </span>
      )}
      {item.draft && <span className="shrink-0 text-text-faint">Draft</span>}
      {!inStack && stack !== null && (
        <span className="shrink-0 text-text-faint">{`Layer ${stack.position} of ${stack.size}`}</span>
      )}
      <StateWords line={line} stage={stage} />
    </span>
  );
}
