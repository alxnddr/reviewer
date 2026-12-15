import { useEffect, useRef, useState, type ReactElement, type ReactNode } from "react";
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
import { pullRequestTarget } from "../../../shared/agent-command-ipc";
import type { GitHubQueue, GitHubQueueFailure } from "../../../shared/github-ipc";
import { pullRequestLabel, pullRequestUrl, type PullRequest } from "../../../shared/pull-request";
import type { QueueRow } from "../../../shared/review-queue";
import {
  ARCHIVABLE,
  ArchiveButton,
  ArchivedEntry,
  UNDER_ARCHIVE,
  UnarchiveButton,
} from "@/components/Archive";
import { Avatar } from "@/components/Avatar";
import { CheckoutSheet } from "@/components/CheckoutSheet";
import { CommandRunLine } from "@/components/CommandRunLine";
import { ConnectGitHub } from "@/components/ConnectGitHub";
import { SettingsPlaceLink, WithSettingsLink } from "@/components/GitHubSettingsLink";
import { ColumnHeading } from "@/components/ReviewHistory";
import { ReadRing } from "@/components/ReadRing";
import { Button } from "@/components/ui/button";
import { TooltipHint } from "@/components/ui/tooltip";
import { copiesPrompt, pressPlan, type PressPlan } from "@/lib/agent-command-press";
import { queueCommandLine, queueRunHint, stillRunningHint } from "@/lib/agent-command-words";
import { useCopyFeedback } from "@/lib/copy-feedback";
import { FocusChevron, StackHeader, type StackChoice } from "@/components/ReviewFocus";
import { githubFailureMessage, queueFailureMessage } from "@/lib/github-failure-message";
import { openFilesPageOnGitHub } from "@/lib/open-on-github";
import { pastedLine, type PastedEntry, type PullRequestState } from "@/lib/pasted-pull-request";
import { refetchFailureWords } from "@/lib/pull-request-failure-message";
import { fetchWaitsFor } from "@/lib/pull-request-moved";
import { openPullRequestHint } from "@/lib/pull-request-names";
import { NEW_MARK_HINT, NOTIFY_ME_EVERY, NOTIFY_ME_HINT } from "@/lib/queue-watch-words";
import { absoluteTime, shortAge } from "@/lib/relative-time";
import { pressReview, type PressInput } from "@/lib/review-press";
import {
  bandLabel,
  queueEntryBands,
  stackPress,
  stageButton,
  stageLine,
  type QueueAction,
  type QueueEntry,
  type QueueStackGroup,
  type StageButton,
  type StageLine,
} from "@/lib/review-queue";
import type { AccountView } from "@/lib/github-connection";
import { cn } from "@/lib/utils";
import { runFor, runIsOut, useAgentCommandStore } from "@/stores/agent-command";
import { usePullRequestFactsStore, type Loadable } from "@/stores/pull-request-facts";
import { refetchKey, usePullRequestStore, validBase } from "@/stores/pull-request";
import { useArchiveUndoStore } from "@/stores/archive-undo";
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
  view: AccountView;
  /** The signed-in login's queue as asked, or null before the first ask. */
  queue: Loadable<GitHubQueue, GitHubQueueFailure> | null;
  /** The queue's rows, or a search's matches among them. */
  rows: readonly QueueRow[];
  /** The rows the reader archived, listed under the Archived entry at the column's foot. */
  archived: readonly QueueRow[];
  /** A pasted address the queue does not list, drawn in place of the rows. */
  pasted: PastedEntry | null;
  searching: boolean;
  now: Date;
  compact: boolean;
};

export function PullRequestsColumn({
  view,
  queue,
  rows,
  archived,
  pasted,
  searching,
  now,
  compact,
}: PullRequestsColumnProps): ReactElement | null {
  if (view.kind === "detecting") {
    // Held blank until main says how gh stands, so the page never rearranges under the reader.
    return null;
  }
  return (
    <section aria-labelledby="review-queue-heading">
      {view.kind === "connected" ? (
        <ConnectedQueue
          login={view.login}
          queue={queue}
          rows={rows}
          archived={archived}
          pasted={pasted}
          searching={searching}
          now={now}
        />
      ) : (
        <>
          <ColumnHeading id="review-queue-heading">Pull requests</ColumnHeading>
          {pasted?.kind === "unconnected" && <UnconnectedRow pr={pasted.pr} />}
          <ConnectGitHub view={view} compact={compact} />
        </>
      )}
    </section>
  );
}

function ConnectedQueue({
  login,
  queue,
  rows,
  archived,
  pasted,
  searching,
  now,
}: {
  login: string;
  queue: Loadable<GitHubQueue, GitHubQueueFailure> | null;
  rows: readonly QueueRow[];
  archived: readonly QueueRow[];
  pasted: PastedEntry | null;
  searching: boolean;
  now: Date;
}): ReactElement {
  const refreshFacts = usePullRequestFactsStore((state) => state.refresh);
  const outcomes = useReviewQueueStore((state) => outcomesFor(state.entry, login));
  const [press, pressStack, sheet] = useRowPress(login);
  const commandLine = queueCommandLine(useAgentCommandStore((state) => state.status));
  const marked = useQueueWatchStore((state) => state.marked);
  const unmark = useQueueWatchStore((state) => state.unmark);
  useRevealMarked(rows, marked);
  const [unfolded, setUnfolded] = useState(false);
  const setArchived = useReviewQueueStore((state) => state.setArchived);
  const offerUndo = useArchiveUndoStore((state) => state.offerUndo);
  const archive = (row: QueueRow): void => {
    void setArchived(login, row.item, true);
    offerUndo(row.item.title, () => void setArchived(login, row.item, false));
  };

  const bands = queueEntryBands(rows);
  const waitingOnly = bands.every((band) => band.kind === "waiting");
  const count = rows.filter((row) => row.stage.kind !== "waiting").length;
  const drawRow = (row: QueueRow, inStack = false): ReactElement => {
    const key = refetchKey(row.item.pullRequest);
    return (
      <QueueRowView
        key={key}
        row={row}
        now={now}
        outcome={outcomes[key] ?? null}
        marked={marked.has(key)}
        inStack={inStack}
        onPress={(action, focus) => {
          unmark(row.item.pullRequest);
          press(row, action, { focus: focus ?? "" });
        }}
        onArchive={() => archive(row)}
      />
    );
  };
  const drawPasted = (row: QueueRow, state: PullRequestState): ReactElement => {
    const pr = row.item.pullRequest;
    const key = refetchKey(pr);
    return (
      <QueueRowView
        key={key}
        row={row}
        now={now}
        outcome={outcomes[key] ?? null}
        marked={false}
        inStack={false}
        pastedState={state}
        onPress={(action, focus) => {
          // The press is recorded at the head it fetched, so the row asks GitHub's head again.
          void press(row, action, { focus: focus ?? "" }).then(() => refreshFacts(pr, null));
        }}
      />
    );
  };
  const drawEntry = (entry: QueueEntry): ReactElement =>
    entry.kind === "row" ? (
      drawRow(entry.row)
    ) : (
      <StackGroupView
        key={entry.stack.key}
        group={entry.stack}
        drawRow={(row) => drawRow(row, true)}
        onPress={(choice, focus) => {
          const plan = stackPress(entry.stack);
          if (plan === null) {
            return Promise.resolve();
          }
          for (const row of entry.stack.rows) {
            unmark(row.item.pullRequest);
          }
          if (choice === "whole" && plan.whole !== null) {
            const { top, trunk, position, size } = plan.whole;
            return press(
              top,
              { kind: "review" },
              { focus, base: trunk, stack: { position, size } },
            );
          }
          return pressStack(plan.each, focus);
        }}
      />
    );

  return (
    <>
      <div className="mb-1.5 flex items-baseline gap-2">
        <ColumnHeading id="review-queue-heading">Pull requests</ColumnHeading>
        {queue?.phase === "loaded" && count > 0 && (
          <span className="text-base text-text-faint tabular-nums">{count}</span>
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
          {commandLine.sentence} <SettingsPlaceLink section="github" place="Change" />
        </p>
      )}
      {pasted === null ? (
        <QueueBody queue={queue} rows={rows} searching={searching} />
      ) : (
        <PastedView pasted={pasted} drawRow={drawPasted} />
      )}
      {pasted === null && searching && (
        <div className="flex flex-col">{rows.map((row) => drawRow(row))}</div>
      )}
      {pasted === null && !searching && (
        <>
          {queue?.phase === "loaded" && rows.length > 0 && waitingOnly && <NothingNeedsYou />}
          {bands.map((band, index) => {
            const waiting = band.kind === "waiting";
            const shown =
              waiting && !unfolded ? band.entries.slice(0, WAITING_SHOWN) : band.entries;
            return (
              <div
                key={band.kind}
                className={cn(
                  index > 0 && "mt-4 border-t border-border pt-3",
                  waiting &&
                    "[&_[data-avatar]]:opacity-60 [&_[data-row-title]]:font-normal [&_[data-row-title]]:text-text-muted",
                )}
              >
                <h3 className="mt-1.5 mb-1 text-sm font-semibold text-foreground">
                  {bandLabel(band.kind)}
                </h3>
                {shown.map((entry) => drawEntry(entry))}
                {band.entries.length > shown.length && (
                  <button
                    type="button"
                    onClick={() => setUnfolded(true)}
                    className="mt-1 inline-flex items-center gap-1 rounded-sm text-xs text-text-faint outline-none hover:text-text-muted focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <ChevronDown aria-hidden="true" className="size-3.5" />
                    {band.entries.length - shown.length} more
                  </button>
                )}
              </div>
            );
          })}
          <ArchivedEntry count={archived.length} className="mt-4">
            {archived.map((row) => (
              <ArchivedQueueRow
                key={refetchKey(row.item.pullRequest)}
                row={row}
                onUnarchive={() => void setArchived(login, row.item, false)}
              />
            ))}
          </ArchivedEntry>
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
    <div className="py-2.5 text-base text-text-muted">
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
  queue,
  rows,
  searching,
}: {
  queue: Loadable<GitHubQueue, GitHubQueueFailure> | null;
  rows: readonly QueueRow[];
  searching: boolean;
}): ReactElement | null {
  const line = "py-2.5 text-base leading-relaxed text-text-muted";
  if (queue === null || queue.phase === "idle" || queue.phase === "loading") {
    return <p className={line}>Asking GitHub…</p>;
  }
  if (queue.phase === "failed") {
    return (
      <p className={line}>
        <WithSettingsLink text={queueFailureMessage(queue.failure)} />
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

/** What a press adds beyond its row: the reader's focus, and for a whole stack reviewed as one,
 * the trunk as its base and the top layer's place in the stack. */
type PressOptions = Pick<PressInput, "focus" | "stack" | "copies"> & { base?: string };

type RowPress = (row: QueueRow, action: QueueAction, options?: PressOptions) => Promise<void>;
type StackLayersPress = (
  layers: readonly { row: QueueRow; action: QueueAction }[],
  focus: string,
) => Promise<void>;

/** A row's press, a stack's presses one layer after another, and the checkout sheet either opens
 * when main knows no checkout of the repository. What each press came to is kept in the store
 * under `login`'s row's key. */
function useRowPress(login: string): [RowPress, StackLayersPress, ReactElement] {
  const setOutcome = useReviewQueueStore((state) => state.setOutcome);
  const [asking, setAsking] = useState<{ pr: PullRequest; retry: () => void } | null>(null);
  // Whether the start tab is still up when a fetch answers: a prompt that lands after the reader
  // left must not overwrite what they copied since.
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  /** One press; answers whether it stopped for a checkout main does not know. */
  const run = async (
    row: QueueRow,
    action: QueueAction,
    options: PressOptions,
  ): Promise<"done" | "noCheckout"> => {
    const pr = row.item.pullRequest;
    const key = refetchKey(pr);
    const settle = (outcome: RowOutcome | null): void => setOutcome(login, key, outcome);
    const base = validBase(options.base ?? row.item.base ?? "");
    if (base === null) {
      openInDialog(pr);
      return "done";
    }
    settle(null);
    const result = await pressReview(
      {
        pr,
        action,
        base,
        title: row.item.title,
        author: row.item.author,
        focus: options.focus ?? "",
        stack: options.stack ?? null,
        copies: options.copies ?? true,
      },
      () => settle({ kind: "preparing" }),
    );
    switch (result.kind) {
      case "waits":
        settle(null);
        return "done";
      case "failed":
        if (result.failure.code === "noCheckout") {
          settle(null);
          return "noCheckout";
        }
        settle({ kind: "failed", failure: result.failure });
        return "done";
      case "prompt": {
        const outcome = { ...result, kind: "prompt", onClipboard: false } as const;
        settle(outcome);
        if (copiesPrompt(result.command) && options.copies !== false && mounted.current) {
          navigator.clipboard.writeText(result.prompt).then(
            () => settle({ ...outcome, onClipboard: true }),
            () => {},
          );
        }
        return "done";
      }
    }
  };

  const press: RowPress = async (row, action, options = {}) => {
    if ((await run(row, action, options)) === "noCheckout") {
      setAsking({ pr: row.item.pullRequest, retry: () => void press(row, action, options) });
    }
  };

  // One after another, because main fetches one pull request at a time; each command, once
  // started, runs on its own, so the reviews themselves run side by side. With no command, each
  // prompt stays on its row to copy: copying them in turn would leave only the last.
  const pressLayers: StackLayersPress = async (layers, focus) => {
    const copies = layers.length === 1;
    for (const [index, { row, action }] of layers.entries()) {
      if ((await run(row, action, { focus, copies })) === "noCheckout") {
        setAsking({
          pr: row.item.pullRequest,
          retry: () => void pressLayers(layers.slice(index), focus),
        });
        return;
      }
    }
  };

  const sheet = (
    <CheckoutSheet
      pr={asking?.pr ?? null}
      onClose={() => setAsking(null)}
      onFound={() => {
        if (asking !== null) {
          setAsking(null);
          asking.retry();
        }
      }}
    />
  );
  return [press, pressLayers, sheet];
}

/** One stack's pull requests together under a header that offers Review stack. */
function StackGroupView({
  group,
  drawRow,
  onPress,
}: {
  group: QueueStackGroup;
  drawRow: (row: QueueRow) => ReactElement;
  onPress: (choice: StackChoice, focus: string) => Promise<void>;
}): ReactElement {
  const [busy, setBusy] = useState(false);
  const runs = pressPlan(useAgentCommandStore((state) => state.status)).kind === "run";
  const waits = usePullRequestStore(
    (state) => state.refetch?.phase === "fetching" || state.busy !== null,
  );
  return (
    <div className="-mx-2.5 my-1 rounded-lg border border-border px-2.5 pb-0.5">
      <StackHeader
        group={group}
        press={stackPress(group)}
        runs={runs}
        busy={busy}
        waits={!busy && waits}
        onPress={(choice, focus) => {
          setBusy(true);
          void onPress(choice, focus).finally(() => setBusy(false));
        }}
      />
      {group.rows.map((row) => drawRow(row))}
    </div>
  );
}

/** Review Pull Request… on `pr`: the address filled in and looked up, for the one case a row
 * cannot decide, a pull request GitHub named no usable base branch for. */
function openInDialog(pr: PullRequest): void {
  const dialog = usePullRequestStore.getState();
  dialog.openDialog();
  dialog.setInput(pullRequestUrl(pr));
  void dialog.locate(pr);
}

/** A pasted address the queue does not list: GitHub's answer as a row, or the address while it is
 * asked, why it did not answer, or the way to Review Pull Request… while gh is not connected. */
function PastedView({
  pasted,
  drawRow,
}: {
  pasted: PastedEntry;
  drawRow: (row: QueueRow, state: PullRequestState) => ReactElement;
}): ReactElement {
  switch (pasted.kind) {
    case "row":
      return drawRow(pasted.row, pasted.state);
    case "reading":
      return (
        <AddressRow pr={pasted.pr}>
          <span className="inline-flex items-center gap-1.5">
            <LoaderCircle aria-hidden="true" className="size-3 animate-spin" />
            Asking GitHub…
          </span>
        </AddressRow>
      );
    case "failed":
      return (
        <AddressRow pr={pasted.pr}>
          <WithSettingsLink text={githubFailureMessage(pasted.failure)} />
        </AddressRow>
      );
    case "unconnected":
      return <UnconnectedRow pr={pasted.pr} />;
  }
}

function UnconnectedRow({ pr }: { pr: PullRequest }): ReactElement {
  return (
    <AddressRow pr={pr}>
      <Button size="sm" variant="outline" data-row-primary onClick={() => openInDialog(pr)}>
        Review Pull Request…
      </Button>
    </AddressRow>
  );
}

/** A pasted pull request known only by its address: the address, the link to it, and one line. */
function AddressRow({ pr, children }: { pr: PullRequest; children: ReactNode }): ReactElement {
  const hint = openPullRequestHint(pr);
  return (
    <div className="-mx-2.5 flex flex-wrap items-center justify-between gap-x-3.5 gap-y-1 rounded-lg px-2.5 py-2 text-xs text-text-muted">
      <TooltipHint content={hint} side="top" align="start">
        <a
          data-start-row
          href={pullRequestUrl(pr)}
          aria-label={hint}
          className="min-w-0 truncate rounded-sm text-sm text-foreground outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
        >
          {pullRequestLabel(pr)}
        </a>
      </TooltipHint>
      {children}
    </div>
  );
}

type QueueRowViewProps = {
  row: QueueRow;
  now: Date;
  outcome: RowOutcome | null;
  /** Told about by main's background check and not seen before this visit. */
  marked: boolean;
  /** Drawn inside its stack's group, which says what the stack is: the row shows its layer. */
  inStack: boolean;
  /** For a pasted pull request the queue does not list, its state on GitHub; null for a queue row. */
  pastedState?: PullRequestState | null;
  onPress: (action: QueueAction, focus?: string) => void;
  /** Archives the row; absent for a pasted pull request, which is in no list to leave. */
  onArchive?: () => void;
};

/** One pull request: title and age, then its name (the link to it), author and stage, and its one
 * button. */
function QueueRowView({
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
  const hint = openPullRequestHint(pr);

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
      <span className="col-start-1 flex min-w-0 items-center gap-x-3 overflow-hidden text-xs whitespace-nowrap text-muted-foreground">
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
      <span className="col-start-2 row-start-2 self-center justify-self-end">
        {button !== null && (
          <RowButton button={button} row={row} outcome={outcome} onPress={onPress} />
        )}
      </span>
      <div className="col-span-2">
        <RowOutcomeView outcome={outcome} pr={pr} />
      </div>
      {/* Last, so Tab meets it after the row's own button; drawn over the age. */}
      {onArchive !== undefined && (
        <ArchiveButton onArchive={onArchive} className="absolute top-1.5 right-1.5" />
      )}
    </div>
  );
}

/** An archived pull request under the column's Archived entry: its title and name, and the way
 * back. */
function ArchivedQueueRow({
  row,
  onUnarchive,
}: {
  row: QueueRow;
  onUnarchive: () => void;
}): ReactElement {
  const { item } = row;
  const pr = item.pullRequest;
  const hint = openPullRequestHint(pr);
  return (
    <div className="-mx-2.5 grid grid-cols-[1fr_auto] items-center gap-x-3.5 rounded-lg px-2.5 py-1.5">
      <span className="flex min-w-0 flex-col">
        <TooltipHint content={item.title} whenTruncated side="top" align="start">
          <span className="min-w-0 truncate text-sm leading-5 text-text-muted">{item.title}</span>
        </TooltipHint>
        <span className="flex min-w-0 gap-x-3 text-xs text-text-faint">
          <TooltipHint content={hint} side="top" align="start">
            <a
              href={pullRequestUrl(pr)}
              aria-label={hint}
              className="inline-flex min-w-0 shrink items-center rounded-sm outline-none hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring"
            >
              <span className="min-w-0 truncate">{`${pr.owner}/${pr.repo}`}</span>
              <span className="shrink-0">&nbsp;#{pr.number}</span>
            </a>
          </TooltipHint>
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

function RowButton({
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
  const press = (
    <TooltipHint content={holds ?? pressHint(button.action, plan)} side="top" align="end">
      <Button
        size="sm"
        variant={button.quiet ? "ghost" : "outline"}
        // `aria-disabled` while it waits, not `disabled`: a disabled button takes no pointer
        // events, and the tooltip that says what it waits for would never open.
        className={cn(
          holds !== null && !busy && "cursor-default opacity-50",
          !button.quiet && "rounded-r-none",
        )}
        disabled={busy}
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
        target={pullRequestTarget(pr)}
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
