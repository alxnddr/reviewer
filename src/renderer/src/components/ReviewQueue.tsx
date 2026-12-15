import { pullRequestKey } from "../../../shared/pull-request";
import { useEffect, useState, type ReactElement, type ReactNode } from "react";
import { Bell, ChevronDown, TriangleAlert } from "lucide-react";
import type { GitHubQueue, GitHubQueueFailure } from "../../../shared/github-ipc";
import type { QueueRow } from "../../../shared/review-queue";
import { ArchivedEntry } from "@/components/Archive";
import { ConnectGitHub } from "@/components/ConnectGitHub";
import { SettingsPlaceLink, WithSettingsLink } from "@/components/GitHubSettingsLink";
import { ColumnHeading } from "@/components/ReviewHistory";
import { TooltipHint } from "@/components/ui/tooltip";
import { queueCommandLine } from "@/lib/agent-command-words";
import { githubFailureMessage } from "@/lib/github-failure-message";
import { type PastedEntry, type PullRequestState } from "@/lib/pasted-pull-request";
import { NOTIFY_ME_EVERY, NOTIFY_ME_HINT } from "@/lib/queue-watch-words";
import { bandLabel, queueEntryBands, type QueueEntry } from "@/lib/review-queue";
import type { AccountView } from "@/lib/github-connection";
import { cn } from "@/lib/utils";
import { useAgentCommandStore } from "@/stores/agent-command";
import { usePullRequestFactsStore, type Loadable } from "@/stores/pull-request-facts";
import { useArchiveUndoStore } from "@/stores/archive-undo";
import { useQueueWatchStore } from "@/stores/queue-watch";
import { outcomesFor, useReviewQueueStore } from "@/stores/review-queue";
import { useSettingsStore } from "@/stores/settings";
import { PastedView, UnconnectedRow } from "@/components/QueuePasted";
import { pressStackGroup, StackGroupView, useRowPress } from "@/components/QueuePress";
import { ArchivedQueueRow, QueueRowView, queueRowId } from "@/components/QueueRow";

const WAITING_SHOWN = 2;

type PullRequestsColumnProps = {
  view: AccountView;
  queue: Loadable<GitHubQueue, GitHubQueueFailure> | null;
  rows: readonly QueueRow[];
  archived: readonly QueueRow[];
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

type ConnectedQueueProps = Omit<PullRequestsColumnProps, "view" | "compact"> & { login: string };

function ConnectedQueue({
  login,
  queue,
  rows,
  archived,
  pasted,
  searching,
  now,
}: ConnectedQueueProps): ReactElement {
  const refreshFacts = usePullRequestFactsStore((state) => state.refresh);
  const outcomes = useReviewQueueStore((state) => outcomesFor(state.entry, login));
  const [press, pressStack, sheet] = useRowPress(login);
  const marked = useQueueWatchStore((state) => state.marked);
  const unmark = useQueueWatchStore((state) => state.unmark);
  useRevealMarked(rows, marked);
  const [unfolded, setUnfolded] = useState(false);
  const archive = useArchiveRow(login);

  const bands = queueEntryBands(rows);
  const waitingOnly = bands.every((band) => band.kind === "waiting");
  const count = rows.filter((row) => row.stage.kind !== "waiting").length;
  const drawRow = (row: QueueRow, inStack = false): ReactElement => {
    const key = pullRequestKey(row.item.pullRequest);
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
    const key = pullRequestKey(pr);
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
        onPress={(choice, focus) =>
          pressStackGroup(entry.stack, choice, focus, { press, pressStack, unmark })
        }
      />
    );

  return (
    <>
      <QueueHeading count={queue?.phase === "loaded" && count > 0 ? count : null} />
      <CommandLineNote />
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
          {queue?.phase === "loaded" && rows.length > 0 && waitingOnly && <WatchedQuiet />}
          <QueueBands
            bands={bands}
            unfolded={unfolded}
            onUnfold={() => setUnfolded(true)}
            drawEntry={drawEntry}
          />
          <ArchivedRows login={login} archived={archived} />
        </>
      )}
      {sheet}
    </>
  );
}

function useArchiveRow(login: string): (row: QueueRow) => void {
  const setArchived = useReviewQueueStore((state) => state.setArchived);
  const offerUndo = useArchiveUndoStore((state) => state.offerUndo);
  return (row) => {
    void setArchived(login, row.item, true);
    offerUndo(row.item.title, () => void setArchived(login, row.item, false));
  };
}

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

function NothingNeedsYou({
  className,
  children,
}: {
  className: string;
  children: ReactNode;
}): ReactElement {
  return (
    <div className={className}>
      <p className="font-medium text-foreground">Nothing needs you.</p>
      <p>{children}</p>
    </div>
  );
}

function WatchedQuiet(): ReactElement {
  const on = useSettingsStore((state) => state.resolved.queueWatch !== "off");
  return (
    <NothingNeedsYou className="py-2.5 text-base text-text-muted">
      {on
        ? "Reviewer tells you when a review is requested."
        : "The bell tells you when a review is requested."}
    </NothingNeedsYou>
  );
}

function QueueHeading({ count }: { count: number | null }): ReactElement {
  return (
    <div className="mb-1.5 flex items-baseline gap-2">
      <ColumnHeading id="review-queue-heading">Pull requests</ColumnHeading>
      {count !== null && <span className="text-base text-text-faint tabular-nums">{count}</span>}
      <span className="flex-1" />
      <WatchBell />
    </div>
  );
}

function CommandLineNote(): ReactElement | null {
  const commandLine = queueCommandLine(useAgentCommandStore((state) => state.status));
  if (commandLine === null) {
    return null;
  }
  return (
    <p className={cn("pb-1 text-xs", commandLine.warning ? "text-text-muted" : "text-text-faint")}>
      {commandLine.warning && (
        <TriangleAlert
          aria-hidden="true"
          className="mr-1 inline size-3.5 -translate-y-px align-middle text-warning"
        />
      )}
      {commandLine.sentence} <SettingsPlaceLink section="github" place="Change" />
    </p>
  );
}

function ArchivedRows({
  login,
  archived,
}: {
  login: string;
  archived: readonly QueueRow[];
}): ReactElement {
  const setArchived = useReviewQueueStore((state) => state.setArchived);
  return (
    <ArchivedEntry count={archived.length} className="mt-4">
      {archived.map((row) => (
        <ArchivedQueueRow
          key={pullRequestKey(row.item.pullRequest)}
          row={row}
          onUnarchive={() => void setArchived(login, row.item, false)}
        />
      ))}
    </ArchivedEntry>
  );
}

function QueueBands({
  bands,
  unfolded,
  onUnfold,
  drawEntry,
}: {
  bands: ReturnType<typeof queueEntryBands>;
  unfolded: boolean;
  onUnfold: () => void;
  drawEntry: (entry: QueueEntry) => ReactElement;
}): ReactElement {
  return (
    <>
      {bands.map((band, index) => {
        const waiting = band.kind === "waiting";
        const shown = waiting && !unfolded ? band.entries.slice(0, WAITING_SHOWN) : band.entries;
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
                onClick={onUnfold}
                className="mt-1 inline-flex items-center gap-1 rounded-sm text-xs text-text-faint outline-none hover:text-text-muted focus-visible:ring-2 focus-visible:ring-ring"
              >
                <ChevronDown aria-hidden="true" className="size-3.5" />
                {band.entries.length - shown.length} more
              </button>
            )}
          </div>
        );
      })}
    </>
  );
}

function useRevealMarked(rows: readonly QueueRow[], marked: ReadonlySet<string>): void {
  const pending = useQueueWatchStore((state) => state.revealPending);
  const revealDone = useQueueWatchStore((state) => state.revealDone);
  const first = rows
    .map((row) => pullRequestKey(row.item.pullRequest))
    .find((key) => marked.has(key));
  useEffect(() => {
    if (!pending || first === undefined) {
      return;
    }
    document.getElementById(queueRowId(first))?.scrollIntoView({ block: "nearest" });
    revealDone();
  }, [pending, first, revealDone]);
}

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
        <WithSettingsLink text={githubFailureMessage(queue.failure)} />
      </p>
    );
  }
  if (rows.length > 0) {
    return null;
  }
  return searching ? (
    <p className={line}>No pull request matches.</p>
  ) : (
    <NothingNeedsYou className={line}>No open pull request asks for your review.</NothingNeedsYou>
  );
}
