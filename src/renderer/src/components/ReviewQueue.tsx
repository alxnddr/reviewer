import { useEffect, useRef, useState, type ReactElement } from "react";
import {
  Bell,
  Check,
  ChevronDown,
  Copy,
  ExternalLink,
  LoaderCircle,
  SquareTerminal,
  TriangleAlert,
} from "lucide-react";
import type { GitHubQueue, GitHubQueueFailure } from "../../../shared/github-ipc";
import { pullRequestUrl, type PullRequest } from "../../../shared/pull-request";
import type { QueueRow } from "../../../shared/review-queue";
import { CheckoutSheet } from "@/components/CheckoutSheet";
import { CommandRunLine } from "@/components/CommandRunLine";
import { ConnectGitHub } from "@/components/ConnectGitHub";
import { SettingsPlaceLink, WithSettingsLink } from "@/components/GitHubSettingsLink";
import { ColumnHeading } from "@/components/ReviewHistory";
import { ReadRing } from "@/components/ReadRing";
import { TooltipHint } from "@/components/ui/tooltip";
import { copiesPrompt, pressPlan, type PressPlan } from "@/lib/agent-command-press";
import { queueCommandLine, queueRunHint, stillRunningHint } from "@/lib/agent-command-words";
import { useCopyFeedback } from "@/lib/copy-feedback";
import { queueFailureMessage } from "@/lib/github-failure-message";
import { openFilesPageOnGitHub } from "@/lib/open-on-github";
import { refetchFailureWords } from "@/lib/pull-request-failure-message";
import { fetchWaitsFor } from "@/lib/pull-request-moved";
import { openPullRequestHint } from "@/lib/pull-request-names";
import { NEW_MARK_HINT, NOTIFY_ME_EVERY, NOTIFY_ME_HINT } from "@/lib/queue-watch-words";
import { absoluteTime, shortAge } from "@/lib/relative-time";
import { pressReview } from "@/lib/review-press";
import {
  bandLabel,
  queueBands,
  stageButton,
  stageLine,
  type QueueAction,
  type StageButton,
  type StageLine,
} from "@/lib/review-queue";
import type { StartConnection } from "@/lib/start-connection";
import { cn } from "@/lib/utils";
import { runFor, runIsOut, useAgentCommandStore } from "@/stores/agent-command";
import type { Loadable } from "@/stores/pull-request-facts";
import { refetchKey, usePullRequestStore, validBase } from "@/stores/pull-request";
import { useQueueWatchStore } from "@/stores/queue-watch";
import { useReviewStore } from "@/stores/review";
import { outcomesFor, useReviewQueueStore, type RowOutcome } from "@/stores/review-queue";
import { useSettingsStore } from "@/stores/settings";

// The start tab's left column: the reader's pull requests in three bands by what they do next
// (`shared/review-queue.ts`'s stage, `lib/review-queue.ts`'s words), or, while gh is not
// connected, the way in. One button per row. Review and Re-review fetch with no dialog and hand
// the agent a prompt (`lib/review-press.ts`); a repository with no known checkout asks one
// question first (`CheckoutSheet`). With the reader's command saved the press runs it, and a
// faint line under the heading says so.

/** How many rows of "Waiting on others" show before the fold. */
const WAITING_SHOWN = 2;

type PullRequestsColumnProps = {
  connection: StartConnection;
  /** The signed-in login's queue as asked, or null before the first ask. */
  queue: Loadable<GitHubQueue, GitHubQueueFailure> | null;
  /** The queue's rows, or a search's matches among them. */
  rows: readonly QueueRow[];
  searching: boolean;
  now: Date;
  compact: boolean;
};

export function PullRequestsColumn({
  connection,
  queue,
  rows,
  searching,
  now,
  compact,
}: PullRequestsColumnProps): ReactElement | null {
  if (connection.kind === "unknown") {
    // Held blank until main says how gh stands, so the page never rearranges under the reader.
    return null;
  }
  return (
    <section aria-labelledby="review-queue-heading">
      {connection.kind === "connected" ? (
        <ConnectedQueue
          login={connection.login}
          queue={queue}
          rows={rows}
          searching={searching}
          now={now}
        />
      ) : (
        <>
          <ColumnHeading id="review-queue-heading">Pull requests</ColumnHeading>
          <ConnectGitHub connection={connection} compact={compact} />
        </>
      )}
    </section>
  );
}

function ConnectedQueue({
  login,
  queue,
  rows,
  searching,
  now,
}: {
  login: string;
  queue: Loadable<GitHubQueue, GitHubQueueFailure> | null;
  rows: readonly QueueRow[];
  searching: boolean;
  now: Date;
}): ReactElement {
  const outcomes = useReviewQueueStore((state) => outcomesFor(state.entry, login));
  const [press, sheet] = useRowPress(login);
  const commandLine = queueCommandLine(useAgentCommandStore((state) => state.status));
  const marked = useQueueWatchStore((state) => state.marked);
  const unmark = useQueueWatchStore((state) => state.unmark);
  useRevealMarked(rows, marked);
  const [unfolded, setUnfolded] = useState(false);

  const bands = queueBands(rows);
  const waitingOnly = bands.every((band) => band.kind === "waiting");
  const count = rows.filter((row) => row.stage.kind !== "waiting").length;
  const drawRow = (row: QueueRow): ReactElement => {
    const key = refetchKey(row.item.pullRequest);
    return (
      <QueueRowView
        key={key}
        row={row}
        now={now}
        outcome={outcomes[key] ?? null}
        marked={marked.has(key)}
        onPress={(action) => {
          unmark(row.item.pullRequest);
          press(row, action);
        }}
      />
    );
  };

  return (
    <>
      <div className="mb-1.5 flex items-baseline gap-2">
        <ColumnHeading id="review-queue-heading">Pull requests</ColumnHeading>
        {queue?.phase === "loaded" && count > 0 && (
          <span className="text-[13.5px] text-text-faint tabular-nums">{count}</span>
        )}
        <span className="flex-1" />
        <WatchBell />
      </div>
      {commandLine !== null && (
        <p
          className={cn(
            "pb-1 text-xs",
            commandLine.warning ? "text-text-muted" : "text-text-faint",
          )}
        >
          {commandLine.warning && (
            <TriangleAlert
              aria-hidden="true"
              className="mr-1 inline size-3.5 -translate-y-px align-middle text-warning"
            />
          )}
          {commandLine.sentence} <SettingsPlaceLink section="pullRequests" place="Change" />
        </p>
      )}
      <QueueBody login={login} queue={queue} rows={rows} searching={searching} />
      {searching ? (
        <div className="flex flex-col">{rows.map((row) => drawRow(row))}</div>
      ) : (
        <>
          {queue?.phase === "loaded" && rows.length > 0 && waitingOnly && <NothingNeedsYou />}
          {bands.map((band) => {
            const waiting = band.kind === "waiting";
            const shown = waiting && !unfolded ? band.rows.slice(0, WAITING_SHOWN) : band.rows;
            return (
              <div
                key={band.kind}
                className={cn(
                  waiting &&
                    "[&_[data-row-title]]:font-normal [&_[data-row-title]]:text-text-muted",
                )}
              >
                <h3 className="mt-[18px] mb-0.5 text-xs text-text-muted first:mt-1.5">
                  {bandLabel(band.kind)}
                </h3>
                {shown.map((row) => drawRow(row))}
                {band.rows.length > shown.length && (
                  <button
                    type="button"
                    onClick={() => setUnfolded(true)}
                    className="mt-1 inline-flex items-center gap-1 rounded-sm text-xs text-text-faint outline-none hover:text-text-muted focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <ChevronDown aria-hidden="true" className="size-3.5" />
                    {band.rows.length - shown.length} more
                  </button>
                )}
              </div>
            );
          })}
        </>
      )}
      {sheet}
    </>
  );
}

/** The heading's bell: main's background check on (every ten minutes) or off. */
function WatchBell(): ReactElement {
  const every = useSettingsStore((state) => state.resolved.queueWatch);
  const update = useSettingsStore((state) => state.update);
  const on = every !== "off";
  return (
    <TooltipHint
      content={
        on
          ? "Reviewer tells you when a pull request needs your review. Click to stop."
          : NOTIFY_ME_HINT
      }
      side="top"
      align="end"
    >
      <button
        type="button"
        aria-pressed={on}
        aria-label={on ? "Stop telling me about review requests" : "Tell me about review requests"}
        onClick={() => void update({ queueWatch: on ? "off" : NOTIFY_ME_EVERY })}
        className={cn(
          "grid size-[26px] place-items-center self-center rounded-md outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring",
          on ? "text-primary" : "text-text-faint hover:text-text-muted",
        )}
      >
        <Bell aria-hidden="true" className="size-[15px]" />
      </button>
    </TooltipHint>
  );
}

function NothingNeedsYou(): ReactElement {
  const on = useSettingsStore((state) => state.resolved.queueWatch !== "off");
  return (
    <div className="py-2.5 text-[13.5px] text-text-muted">
      <p className="font-medium text-foreground">Nothing needs you.</p>
      <p>
        {on
          ? "Reviewer tells you when a review is requested."
          : "The bell tells you when a review is requested."}
      </p>
    </div>
  );
}

/** The element id of a queue row, for the reveal. The key is data (it holds `:` and `/`), so it is
 * looked up with `getElementById`, never a selector. */
function queueRowId(key: string): string {
  return `queue-row:${key}`;
}

/** Scrolls the first row marked New into view when a click on the notification asked for it and
 * that row is drawn; the ask stays until then, since the marks arrive a moment after the page. */
function useRevealMarked(rows: readonly QueueRow[], marked: ReadonlySet<string>): void {
  const pending = useQueueWatchStore((state) => state.revealPending);
  const revealDone = useQueueWatchStore((state) => state.revealDone);
  const first = rows.map((row) => refetchKey(row.item.pullRequest)).find((key) => marked.has(key));
  useEffect(() => {
    if (!pending || first === undefined) {
      return;
    }
    document.getElementById(queueRowId(first))?.scrollIntoView({ block: "nearest" });
    revealDone();
  }, [pending, first, revealDone]);
}

/** What stands under the heading when there are no rows to draw: the first ask on its way, why
 * there is no answer, or that the answer holds nothing for the reader. Nothing once there are
 * rows: a failed refresh keeps the last rows and says nothing over them. */
function QueueBody({
  login,
  queue,
  rows,
  searching,
}: {
  login: string;
  queue: Loadable<GitHubQueue, GitHubQueueFailure> | null;
  rows: readonly QueueRow[];
  searching: boolean;
}): ReactElement | null {
  const line = "py-2.5 text-[13.5px] leading-relaxed text-text-muted";
  if (queue === null || queue.phase === "idle" || queue.phase === "loading") {
    return <p className={line}>Asking GitHub…</p>;
  }
  if (queue.phase === "failed") {
    return (
      <p className={line}>
        <WithSettingsLink text={queueFailureMessage(queue.failure, { kind: "gh", login })} />
      </p>
    );
  }
  if (rows.length > 0) {
    return null;
  }
  return searching ? (
    <p className={line}>No pull request matches.</p>
  ) : (
    <div className={line}>
      <p className="font-medium text-foreground">Nothing needs you.</p>
      <p>No open pull request asks for your review.</p>
    </div>
  );
}

/** A row's press, and the checkout sheet it opens when main knows no checkout of the repository.
 * What each press came to is kept in the store under `login`'s row's key. */
function useRowPress(login: string): [(row: QueueRow, action: QueueAction) => void, ReactElement] {
  const setOutcome = useReviewQueueStore((state) => state.setOutcome);
  const [asking, setAsking] = useState<{ row: QueueRow; action: QueueAction } | null>(null);
  // Whether the start tab is still up when a fetch answers: a prompt that lands after the reader
  // left must not overwrite what they copied since.
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const press = (row: QueueRow, action: QueueAction): void => {
    const pr = row.item.pullRequest;
    const key = refetchKey(pr);
    const settle = (outcome: RowOutcome | null): void => setOutcome(login, key, outcome);
    const base = validBase(row.item.base ?? "");
    if (base === null) {
      openInDialog(pr);
      return;
    }
    settle(null);
    void pressReview({ pr, action, base, title: row.item.title, author: row.item.author }, () =>
      settle({ kind: "preparing" }),
    ).then((result) => {
      switch (result.kind) {
        case "waits":
          settle(null);
          return;
        case "failed":
          if (result.failure.code === "noCheckout") {
            settle(null);
            setAsking({ row, action });
          } else {
            settle({ kind: "failed", failure: result.failure });
          }
          return;
        case "prompt": {
          const outcome = { ...result, kind: "prompt", onClipboard: false } as const;
          settle(outcome);
          if (copiesPrompt(result.command) && mounted.current) {
            navigator.clipboard.writeText(result.prompt).then(
              () => settle({ ...outcome, onClipboard: true }),
              () => {},
            );
          }
        }
      }
    });
  };

  const sheet = (
    <CheckoutSheet
      pr={asking?.row.item.pullRequest ?? null}
      onClose={() => setAsking(null)}
      onFound={() => {
        if (asking !== null) {
          setAsking(null);
          press(asking.row, asking.action);
        }
      }}
    />
  );
  return [press, sheet];
}

/** Review Pull Request… on `pr`: the address filled in and looked up, for the one case a row
 * cannot decide, a pull request GitHub named no usable base branch for. */
function openInDialog(pr: PullRequest): void {
  const dialog = usePullRequestStore.getState();
  dialog.openDialog();
  dialog.setInput(pullRequestUrl(pr));
  void dialog.locate(pr);
}

type QueueRowViewProps = {
  row: QueueRow;
  now: Date;
  outcome: RowOutcome | null;
  /** Told about by main's background check and not seen before this visit. */
  marked: boolean;
  onPress: (action: QueueAction) => void;
};

/** One pull request: title and age, then its name (the link to it), author and stage, and its one
 * button. */
function QueueRowView({ row, now, outcome, marked, onPress }: QueueRowViewProps): ReactElement {
  const { item, stage } = row;
  const pr = item.pullRequest;
  const about = refetchKey(pr);
  const line = stageLine(stage, now.getTime());
  const button = stageButton(stage);
  const hint = openPullRequestHint(pr);

  return (
    <div
      id={queueRowId(about)}
      className="relative -mx-2.5 grid grid-cols-[1fr_auto] gap-x-3.5 rounded-lg px-2.5 py-[9px] hover:bg-muted/80"
    >
      {marked && (
        <TooltipHint content={NEW_MARK_HINT} side="top" align="start">
          <span
            aria-label="New"
            className="absolute top-4 -left-1 size-1.5 rounded-full bg-primary"
          />
        </TooltipHint>
      )}
      <TooltipHint content={item.title} whenTruncated side="top" align="start">
        <span data-row-title className="min-w-0 truncate text-[13.5px] font-medium text-foreground">
          {item.title}
        </span>
      </TooltipHint>
      <span
        className="text-right text-xs text-text-faint tabular-nums"
        title={absoluteTime(item.updatedAt)}
      >
        {shortAge(item.updatedAt, now)}
      </span>
      <span className="col-start-1 flex min-w-0 items-center gap-2.5 overflow-hidden text-[12.5px] whitespace-nowrap text-text-muted">
        <TooltipHint content={hint} side="top" align="start">
          <a
            data-start-row
            href={pullRequestUrl(pr)}
            aria-label={hint}
            className="inline-flex min-w-0 shrink items-center rounded-sm outline-none hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span className="min-w-0 truncate">{`${pr.owner}/${pr.repo}`}</span>
            <span className="shrink-0">&nbsp;#{pr.number}</span>
          </a>
        </TooltipHint>
        {item.author !== null && (
          <span className="min-w-0 shrink-[100] truncate text-text-faint">{item.author}</span>
        )}
        {item.draft && <span className="shrink-0 text-text-faint">Draft</span>}
        <StateWords line={line} stage={stage} />
      </span>
      <span className="col-start-2 row-start-2 self-center justify-self-end">
        {button !== null && (
          <RowButton button={button} row={row} outcome={outcome} onPress={onPress} />
        )}
      </span>
      <div className="col-span-2">
        <RowOutcomeView outcome={outcome} pr={pr} />
      </div>
    </div>
  );
}

function StateWords({ line, stage }: { line: StageLine; stage: QueueRow["stage"] }): ReactElement {
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1.5",
        line.tone === "accent" && "font-medium text-primary",
        line.tone === "plain" && "text-foreground",
        line.tone === "quiet" && "text-text-muted",
      )}
    >
      {line.mark === "dot" && (
        <span aria-hidden="true" className="size-[7px] rounded-full bg-current" />
      )}
      {line.mark === "spinner" && (
        <LoaderCircle aria-hidden="true" className="size-3 animate-spin text-text-muted" />
      )}
      {line.mark === "ring" && stage.kind === "reading" && (
        <ReadRing tally={{ read: stage.read, total: stage.total }} />
      )}
      {line.text}
    </span>
  );
}

const ROW_BUTTON =
  "inline-flex h-[26px] items-center gap-1.5 rounded-[7px] border px-[11px] text-[12.5px] font-medium whitespace-nowrap shadow-xs outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60 [&_svg]:size-3.5";
const ROW_BUTTON_PLAIN = "border-border-strong bg-popover text-foreground hover:bg-muted";
const ROW_BUTTON_PRIMARY =
  "border-transparent bg-primary text-primary-foreground hover:bg-primary/85";

function RowButton({
  button,
  row,
  outcome,
  onPress,
}: {
  button: StageButton;
  row: QueueRow;
  outcome: RowOutcome | null;
  onPress: (action: QueueAction) => void;
}): ReactElement {
  const openReviewByPath = useReviewStore((state) => state.openReviewByPath);
  switch (button.kind) {
    case "open":
      return (
        <button
          type="button"
          onClick={() => void openReviewByPath(button.path)}
          className={cn(ROW_BUTTON, button.primary ? ROW_BUTTON_PRIMARY : ROW_BUTTON_PLAIN)}
        >
          {button.label}
        </button>
      );
    case "finish":
      return (
        <button
          type="button"
          onClick={() => openFilesPageOnGitHub(row.item.pullRequest)}
          className={cn(ROW_BUTTON, ROW_BUTTON_PLAIN)}
        >
          {button.label}
          <ExternalLink aria-hidden="true" />
        </button>
      );
    case "press":
      return <PressButton button={button} row={row} outcome={outcome} onPress={onPress} />;
  }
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
  onPress: (action: QueueAction) => void;
}): ReactElement {
  const pr = row.item.pullRequest;
  const about = refetchKey(pr);
  const fetching = usePullRequestStore(
    (state) => state.refetch?.phase === "fetching" && state.refetch.about === about,
  );
  const waitsFor = usePullRequestStore((state) =>
    fetchWaitsFor(state.refetch, about, state.busy !== null),
  );
  const preparing = outcome?.kind === "preparing";
  const busy = fetching || preparing;
  // The status is selected and the plan derived here: a selector that builds an object would hand
  // React a new snapshot on every read, which loops.
  const plan = pressPlan(useAgentCommandStore((state) => state.status));
  const running = useAgentCommandStore((state) => runIsOut(runFor(state.runs, pr)));
  const holds = waitsFor ?? (running && plan.kind === "run" ? stillRunningHint(plan.name) : null);
  return (
    <TooltipHint content={holds ?? pressHint(button.action, plan)} side="top" align="end">
      <button
        type="button"
        // `aria-disabled` while it waits, not `disabled`: a disabled button takes no pointer
        // events, and the tooltip that says what it waits for would never open.
        className={cn(
          ROW_BUTTON,
          ROW_BUTTON_PLAIN,
          holds !== null && !busy && "cursor-default opacity-50",
        )}
        disabled={busy}
        aria-disabled={holds !== null}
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
      </button>
    </TooltipHint>
  );
}

/** What a busy row's button says: the fetch, then the prompt being made, then the reader's
 * command running. Null when it is not busy and says its action. */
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

/** Under a row: the prompt copied, as before a command existed; the line about the command when
 * the press ran it or fell back from it; or, with no press here, the pull request's run started
 * from elsewhere, which `CommandRunLine` finds by itself. */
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
  if (
    outcome?.kind === "failed" ||
    (outcome?.kind === "prompt" && outcome.command.kind === "none")
  ) {
    return <RowOutcomeLine outcome={outcome} pr={pr} />;
  }
  return (
    <>
      <CommandRunLine
        pr={pr}
        press={outcome?.command ?? null}
        onClipboard={outcome?.onClipboard ?? false}
        prompt={outcome?.prompt ?? null}
      />
      {outcome !== null && outcome.historyNotice !== null && (
        <p className="text-xs text-text-muted">{outcome.historyNotice}</p>
      )}
    </>
  );
}

/** What the row's press came to: the prompt on the clipboard (or ready to copy, when the
 * clipboard refused), or why it did not run. */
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
