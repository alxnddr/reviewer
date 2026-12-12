import { useEffect, useRef, useState, type ReactElement } from "react";
import {
  Bell,
  Check,
  ChevronRight,
  Copy,
  ExternalLink,
  LoaderCircle,
  SquareTerminal,
  TriangleAlert,
} from "lucide-react";
import type { GitHubQueue, GitHubQueueFailure } from "../../../shared/github-ipc";
import { pullRequestUrl, type PullRequest } from "../../../shared/pull-request";
import type { PreparedPullRequest, PullRequestBase } from "../../../shared/pull-request-ipc";
import { DEVELOPER_SIGNED } from "../../../shared/developer-signed";
import type { QueueReview, QueueRow } from "../../../shared/review-queue";
import { CommandRunLine } from "@/components/CommandRunLine";
import { SettingsPlaceLink, WithSettingsLink } from "@/components/GitHubSettingsLink";
import { RecentReviewLines } from "@/components/RecentReviewLines";
import { START_INSET, StartHeading } from "@/components/StartChrome";
import { Button } from "@/components/ui/button";
import { TooltipHint } from "@/components/ui/tooltip";
import {
  copiesPrompt,
  pressCommand,
  pressPlan,
  runRequest,
  type PressPlan,
} from "@/lib/agent-command-press";
import { queueCommandLine, queueRunHint, stillRunningHint } from "@/lib/agent-command-words";
import { useCopyFeedback } from "@/lib/copy-feedback";
import { queueFailureMessage } from "@/lib/github-failure-message";
import { refetchFailureWords } from "@/lib/pull-request-failure-message";
import { fetchWaitsFor } from "@/lib/pull-request-moved";
import { openPullRequestHint } from "@/lib/pull-request-names";
import { deliveryOf, type QueueWatchDelivery } from "@/lib/queue-watch-row";
import {
  NEW_MARK,
  NEW_MARK_HINT,
  NOTIFY_ME,
  NOTIFY_ME_EVERY,
  NOTIFY_ME_HINT,
  turnedOnSentence,
} from "@/lib/queue-watch-words";
import { absoluteTime, shortAge } from "@/lib/relative-time";
import {
  actionLabel,
  bandLabel,
  coverageNote,
  queueAction,
  queueBands,
  queuePrompt,
  standingPhrase,
  type QueueAction,
} from "@/lib/review-queue";
import { cn } from "@/lib/utils";
import { runFor, runIsOut, useAgentCommandStore } from "@/stores/agent-command";
import type { Loadable } from "@/stores/pull-request-facts";
import {
  promptHistoryFor,
  refetchKey,
  usePullRequestStore,
  validBase,
} from "@/stores/pull-request";
import { useQueueWatchStore } from "@/stores/queue-watch";
import { useRecentReviewsStore } from "@/stores/recent-reviews";
import { useReviewStore } from "@/stores/review";
import { outcomesFor, useReviewQueueStore, type RowOutcome } from "@/stores/review-queue";
import { useSettingsStore } from "@/stores/settings";

// The reader's review queue, first in the start screen's scroller while their `gh` is signed in:
// the open pull requests they review, each with the reviews made of it here under it and the one
// thing to do about it. `shared/review-queue.ts` decides every row (the join, the standing, the
// band) and `lib/review-queue.ts` its words; this draws them and runs a row's one action. The
// screen's header says why it is on the start screen at all, and why only with gh.
//
// **A row answers the questions a reader brings to this screen, and nothing else** (the owner
// asked for room and for "only what should exist"). Line one is what the pull request is called
// and how long since anything happened on it. Line two is which one it is (its name, the link to
// it, never cut before the title is), who wrote it, whether it is a draft, and in the first band
// why it is there. No avatar, no checks, no counts that cost a request per row: the overview of a
// review has those. One button, only where there is something to start.
//
// **Review and Re-review prepare without a dialog** when main knows the repository's checkout: the
// fetch with no dialog (`stores/pull-request.ts`'s `fetchNewCommits`, the overview's own), then
// the pull request's history written (`promptHistoryFor`, the button saying "Preparing…" until it
// is), then the prompt from the one builder per kind (`queuePrompt`), naming that file, copied,
// and said on the row with a way to copy it again. A history that could not be written does not
// stop it: the prompt says there is none, and the row says so after its Copy again. The prompt is
// copied only while the start screen is still up, the dialog's rule: a fetch that finishes after
// the reader left must not overwrite what they copied since.
//
// **With the reader's command saved, the press runs it instead of copying**
// (`lib/agent-command-press.ts`, the one rule the dialog and the overview's callout follow too).
// The screen says so before the press: a faint line under the heading names the program, with
// Change to Settings ▸ Pull requests, and each Review carries a terminal glyph and a tooltip that
// names it. The line under the row is then `CommandRunLine`'s (running, finished, how it failed,
// Copy prompt), and while the pull request's run is out its button says "Running…" and asks
// nothing. A run main refuses falls back to the copy above. A run goes on when the reader leaves
// the screen mid-fetch: the press asked for it, and a run overwrites nothing of theirs.
// When there is no base branch to fetch against, or no checkout known, Review Pull Request… opens
// on that pull request, because it is the place that asks. Any other failure is one quiet sentence
// on the row, in the overview's words for the same fetch. One fetch runs at a time, so while one
// runs every other row's button says what it waits for and the rest of each row stays usable.
//
// **Hearing about new requests** (`main/queue-watch/`). While the reader has not turned main's
// background check on, the heading offers it where they feel the need, a faint Notify me before
// Refresh, which chooses every 10 minutes and says under the heading, for the rest of the visit,
// what will now happen in the way this build can do it (a notification, or the Dock), with Change
// to Settings ▸ Pull requests. Once on, the heading draws nothing more. A row main told the reader
// about and they had not seen is marked New for the visit (`stores/queue-watch.ts`'s `marked`):
// a dot in the row's left gutter and the word before its age, so no other row's text moves and the
// mark stays clear of line two, where the button and the reasons are, and of the run line under
// it. Pressing the row's Review takes its mark away. A click on the notification asks for the
// first marked row to be scrolled into view, which happens once the marks have arrived.
//
// **Its reviews sit under it**, drawn by `RecentReviewLines` like every review on the screen: the
// newest one always, older ones behind "N earlier reviews". A review of only what changed since
// the one before says so in words. A review drawn here is not drawn again in the list below
// (`claimedReviews`, read by `ReviewHistory`).
//
// **Keyboard.** Everything here is an ordinary button or link, in reading order: the name, the
// action, the reviews. The first thing of each row carries `data-start-row`, which is where the
// search field's ↓ lands (`ReviewHistory`).

type ReviewQueueProps = {
  /** The login gh is signed in as: whose queue this is. */
  login: string;
  /** That login's queue as asked, or null before the first ask. */
  queue: Loadable<GitHubQueue, GitHubQueueFailure> | null;
  /** The queue joined with the reviews here (`queueRows`). */
  rows: readonly QueueRow[];
  now: Date;
};

export function ReviewQueue({ login, queue, rows, now }: ReviewQueueProps): ReactElement {
  const refreshQueue = useReviewQueueStore((state) => state.refresh);
  const refreshRecents = useRecentReviewsStore((state) => state.refresh);
  const [refreshing, setRefreshing] = useState(false);
  const outcomes = useReviewQueueStore((state) => outcomesFor(state.entry, login));
  const act = useRowAction(login);

  const refresh = (): void => {
    setRefreshing(true);
    void Promise.all([refreshQueue(login), refreshRecents()]).finally(() => setRefreshing(false));
  };

  const loaded = queue?.phase === "loaded" ? queue.value : null;
  const bands = queueBands(rows);
  // The status is selected and the line derived here: a selector that builds an object would hand
  // React a new snapshot on every read, which loops.
  const commandLine = queueCommandLine(useAgentCommandStore((state) => state.status));
  const watch = useWatchHeading();
  const marked = useQueueWatchStore((state) => state.marked);
  const unmark = useQueueWatchStore((state) => state.unmark);
  useRevealMarked(rows, marked);

  return (
    <section aria-labelledby="review-queue-heading" className="pb-4">
      <div className={cn(START_INSET, "flex items-baseline gap-3 pt-1 pb-1")}>
        <StartHeading id="review-queue-heading">Pull requests</StartHeading>
        <span className="ml-auto flex shrink-0 items-baseline gap-1.5 text-xs text-text-faint tabular-nums">
          {loaded !== null && rows.length > 0 && (
            <>
              <span>{rows.length}</span>
              <span aria-hidden="true">·</span>
            </>
          )}
          {watch.offer && (
            <>
              <NotifyMe onPress={watch.turnOn} />
              <span aria-hidden="true">·</span>
            </>
          )}
          <button
            type="button"
            disabled={refreshing}
            onClick={refresh}
            className="rounded-sm text-text-muted outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default disabled:text-text-faint"
          >
            {refreshing ? "Refreshing…" : "Refresh"}
          </button>
        </span>
      </div>
      {/* What Review does, said once for every row rather than on each button's hover. A
          program the login shell last said it can't find takes the warning glyph: Review would
          fail, and this line is where the reader learns it before the press. */}
      {commandLine !== null && (
        <p
          className={cn(
            START_INSET,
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
      {watch.turnedOn !== null && (
        <p role="status" className={cn(START_INSET, "pb-1 text-xs text-text-faint")}>
          {watch.turnedOn} <SettingsPlaceLink section="pullRequests" place="Change" />
        </p>
      )}
      <QueueBody login={login} queue={queue} rows={rows} />
      {bands.map((band) => (
        <div key={band.kind} className="mt-3 first:mt-0">
          <h3 className="px-2.5 py-1 text-xs text-text-faint">{bandLabel(band.kind)}</h3>
          <div className="flex flex-col gap-1">
            {band.rows.map((row) => {
              const key = refetchKey(row.item.pullRequest);
              return (
                <QueueRowView
                  key={key}
                  row={row}
                  now={now}
                  outcome={outcomes[key] ?? null}
                  marked={marked.has(key)}
                  onAct={(action) => {
                    unmark(row.item.pullRequest);
                    act(row, action);
                  }}
                />
              );
            })}
          </div>
        </div>
      ))}
      {loaded !== null &&
        loaded.total > loaded.items.length && (
          // The inbox's words for the same cut: one page of the search, newest activity first.
          <p className="mt-2 px-2.5 text-xs text-text-faint">
            GitHub found {loaded.total}; these are the most recently updated.
          </p>
        )}
    </section>
  );
}

/** The heading's part in main's background check: whether to offer Notify me (the check is off),
 * its press, and once pressed in this visit, the sentence that says what now happens. */
type WatchHeading = { offer: boolean; turnOn: () => void; turnedOn: string | null };

function useWatchHeading(): WatchHeading {
  const every = useSettingsStore((state) => state.resolved.queueWatch);
  const update = useSettingsStore((state) => state.update);
  // Main's answer once it has one; before it, what this build can do (`shared/developer-signed.ts`).
  const delivery: QueueWatchDelivery = useQueueWatchStore((state) =>
    deliveryOf(
      state.status ?? { delivery: { kind: "untried" }, developerSigned: DEVELOPER_SIGNED },
    ),
  );
  // Component state: the sentence is the answer to this press, said for this visit, and Settings
  // says it from then on.
  const [pressed, setPressed] = useState(false);
  return {
    offer: every === "off",
    turnOn: () => {
      setPressed(true);
      void update({ queueWatch: NOTIFY_ME_EVERY });
    },
    turnedOn: pressed && every !== "off" ? turnedOnSentence(every, delivery) : null,
  };
}

/** Notify me: a faint text button among the heading's counts, with what it will do in its
 * tooltip. */
function NotifyMe({ onPress }: { onPress: () => void }): ReactElement {
  return (
    <TooltipHint content={NOTIFY_ME_HINT} side="top" align="end">
      <button
        type="button"
        onClick={onPress}
        className="inline-flex items-center gap-1 self-center rounded-sm text-text-muted outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
      >
        <Bell aria-hidden="true" className="size-3" />
        {NOTIFY_ME}
      </button>
    </TooltipHint>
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
 * rows: a failed refresh keeps the last rows and says nothing over them, the facts' rule. */
function QueueBody({
  login,
  queue,
  rows,
}: Pick<ReviewQueueProps, "login" | "queue" | "rows">): ReactElement | null {
  const line = "mt-1 px-2.5 text-sm leading-relaxed text-text-muted";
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
  return rows.length === 0 ? <p className={line}>Nothing is waiting on you.</p> : null;
}

/** A row's one action, run: fetch with no dialog, then the prompt, copied. Answers the function a
 * row calls; what each run came to is kept in the store under `login`'s row's key, and dropped
 * there if gh is signed in as someone else by the time it settles. */
function useRowAction(login: string): (row: QueueRow, action: QueueAction) => void {
  const setOutcome = useReviewQueueStore((state) => state.setOutcome);
  const fetchNewCommits = usePullRequestStore((state) => state.fetchNewCommits);
  const refreshPullRequestHeads = useReviewStore((state) => state.refreshPullRequestHeads);
  const reviewTemplate = useSettingsStore((state) => state.resolved.pullRequestPrompt);
  const reReviewTemplate = useSettingsStore((state) => state.resolved.pullRequestReReviewPrompt);
  const runCommand = useAgentCommandStore((state) => state.run);
  // Whether the start screen is still up when a fetch answers (see the header).
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  return (row, action) => {
    const pr = row.item.pullRequest;
    const key = refetchKey(pr);
    const settle = (outcome: RowOutcome | null): void => setOutcome(login, key, outcome);
    const base = validBase(row.item.base ?? "");
    if (base === null) {
      openInDialog(pr);
      return;
    }
    settle(null);
    void fetchNewCommits(pr, base).then((answer) => {
      switch (answer.kind) {
        // Another fetch or the dialog was running; the button said so before the click.
        case "waits":
          break;
        case "failed":
          if (answer.failure.code === "noCheckout") {
            openInDialog(pr);
          } else {
            settle({ kind: "failed", failure: answer.failure });
          }
          break;
        case "fetched": {
          // An open review of this pull request now has a newer head to warn about.
          void refreshPullRequestHeads(pr);
          void handOverPrompt(row, action, base, answer.prepared, settle);
          break;
        }
      }
    });
  };

  /** The fetched pull request's history written, its prompt built with it and kept on the row,
   * then handed to the reader's command when one runs (`lib/agent-command-press.ts`), else
   * copied. */
  async function handOverPrompt(
    row: QueueRow,
    action: QueueAction,
    base: PullRequestBase,
    prepared: PreparedPullRequest,
    settle: (outcome: RowOutcome | null) => void,
  ): Promise<void> {
    settle({ kind: "preparing" });
    const pr = row.item.pullRequest;
    const history = await promptHistoryFor(pr);
    const prompt = queuePrompt(action, pr, base, prepared, history.value, {
      review: reviewTemplate,
      reReview: reReviewTemplate,
    });
    const historyNotice = history.notice;
    // The plan as the press lands, not as the button drew it: a command removed meanwhile is a
    // copy, as main would refuse it anyway.
    const command = await pressCommand(
      pressPlan(useAgentCommandStore.getState().status),
      runRequest({
        pr,
        action,
        base,
        head: prepared.head,
        title: row.item.title,
        author: row.item.author,
        prompt,
      }),
      runCommand,
    );
    const outcome = { kind: "prompt", prompt, onClipboard: false, historyNotice, command } as const;
    settle(outcome);
    // A run started copies nothing; a command refused falls back to the copy, under the copy's
    // own rule (see the header).
    if (copiesPrompt(command) && mounted.current) {
      navigator.clipboard.writeText(prompt).then(
        () => settle({ ...outcome, onClipboard: true }),
        () => {},
      );
    }
  }
}

/** Review Pull Request… on `pr`, the way an inbox row opens it: the address filled in and looked
 * up, so the dialog asks for the checkout or the base the row could not decide. */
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
  onAct: (action: QueueAction) => void;
};

/** One pull request and its reviews. Not a button itself: its name, its action and its reviews
 * are, each its own stop. */
function QueueRowView({ row, now, outcome, marked, onAct }: QueueRowViewProps): ReactElement {
  const { item, standing } = row;
  const pr = item.pullRequest;
  const about = refetchKey(pr);
  const fetching = usePullRequestStore(
    (state) => state.refetch?.phase === "fetching" && state.refetch.about === about,
  );
  const waitsFor = usePullRequestStore((state) =>
    fetchWaitsFor(state.refetch, about, state.busy !== null),
  );
  // The history is written between the fetch and the prompt; the button stays busy through it,
  // so a second press cannot start another fetch under a prompt not yet built.
  const preparing = outcome?.kind === "preparing";
  const busy = fetching || preparing;
  // The status is selected and the plan derived here: a selector that builds an object would hand
  // React a new snapshot on every read, which loops.
  const plan = pressPlan(useAgentCommandStore((state) => state.status));
  // This pull request's last run has not ended: a second press would be refused, so the button
  // says so and asks nothing (main refuses `running` whatever the window does).
  const running = useAgentCommandStore((state) => runIsOut(runFor(state.runs, pr)));
  const holds = waitsFor ?? (running && plan.kind === "run" ? stillRunningHint(plan.name) : null);
  const action = queueAction(standing);
  const phrase = standingPhrase(standing);
  const hint = openPullRequestHint(pr);

  return (
    <div id={queueRowId(about)} className="relative flex flex-col gap-1 px-2.5 py-1.5">
      {marked && <NewDot />}
      <div className="flex min-w-0 flex-col gap-0.5">
        {/* The age at the right of line one on every row, so the ages of a band line up whether
            or not a row has a button. */}
        <span className="flex w-full min-w-0 items-baseline gap-3">
          <TooltipHint content={item.title} whenTruncated side="top" align="start">
            <span className="min-w-0 flex-1 truncate text-sm text-foreground">{item.title}</span>
          </TooltipHint>
          {marked && (
            <TooltipHint content={NEW_MARK_HINT} side="top" align="end">
              <span className="shrink-0 text-xs font-medium text-primary">{NEW_MARK}</span>
            </TooltipHint>
          )}
          <span
            className="shrink-0 text-xs tabular-nums text-text-faint"
            title={absoluteTime(item.updatedAt)}
          >
            {shortAge(item.updatedAt, now)}
          </span>
        </span>
        <span className="flex min-h-6 w-full min-w-0 items-center gap-1.5 text-xs text-text-muted">
          <TooltipHint content={hint} side="top" align="start">
            {/* The identity block's recipe: the name is the link, opened by main like every link
                out. The author gives way first and the repository last; the number never does. */}
            <a
              data-start-row
              href={pullRequestUrl(pr)}
              aria-label={hint}
              className="inline-flex min-w-0 shrink items-center gap-1 rounded-sm font-medium text-text-muted outline-none hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring"
            >
              <span className="min-w-0 truncate">{`${pr.owner}/${pr.repo}`}</span>
              <span className="shrink-0">#{pr.number}</span>
              <ExternalLink aria-hidden="true" className="size-3 shrink-0 text-text-faint" />
            </a>
          </TooltipHint>
          {item.author !== null && <Fact>{item.author}</Fact>}
          {item.draft && <Fact fixed>Draft</Fact>}
          {/* Why the row is in its band is never cut: it is what the reader acts on. */}
          {phrase !== null && (
            <Fact fixed strong>
              {phrase}
            </Fact>
          )}
          {action !== null && (
            <TooltipHint content={holds ?? actionHint(action, plan)} side="top" align="end">
              <Button
                variant="outline"
                size="xs"
                // `aria-disabled` while it waits, not `disabled`: a disabled button takes no
                // pointer events, and the tooltip that says what it waits for would never open
                // (the moved callout's reason).
                className={cn(
                  "ml-auto shrink-0",
                  holds !== null && !busy && "cursor-default opacity-50",
                )}
                disabled={busy}
                aria-disabled={holds !== null}
                onClick={() => {
                  if (holds === null) {
                    onAct(action);
                  }
                }}
              >
                {busy || running ? (
                  <LoaderCircle className="animate-spin" />
                ) : (
                  plan.kind === "run" && <SquareTerminal aria-hidden="true" />
                )}
                {busyLabel(fetching, preparing, running) ?? actionLabel(action)}
              </Button>
            </TooltipHint>
          )}
        </span>
      </div>
      <RowOutcomeView outcome={outcome} pr={pr} />
      {row.reviews.length > 0 && <QueueReviews reviews={row.reviews} now={now} />}
    </div>
  );
}

/** The New mark's dot, in the row's left gutter beside the title, so it takes no room from the
 * text. Decorative: the word beside the age says it for a screen reader too. */
function NewDot(): ReactElement {
  return (
    <span
      aria-hidden="true"
      className="absolute top-[13px] -left-0.5 size-1.5 rounded-full bg-primary"
    />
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

/** A row button's tooltip: what the press does, by the plan for it. */
function actionHint(action: QueueAction, plan: PressPlan): string {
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
 * from elsewhere (Review Pull Request…), which `CommandRunLine` finds by itself. */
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

type FactProps = {
  children: string;
  /** Drawn in the foreground: the phrase that says why the row is in its band. */
  strong?: boolean;
  /** Never cut. */
  fixed?: boolean;
};

/** One fact on a row's second line, after a separator. One that is not `fixed` gives way before
 * the name does. */
function Fact({ children, strong = false, fixed = false }: FactProps): ReactElement {
  return (
    <span className={cn("flex items-center gap-1.5", fixed ? "shrink-0" : "min-w-0 shrink-[100]")}>
      <span aria-hidden="true" className="text-text-faint">
        ·
      </span>
      <span className={cn("truncate", strong && "text-foreground")}>{children}</span>
    </span>
  );
}

/** What the row's action came to: the prompt on the clipboard (or ready to copy, when the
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
      <p role="status" className="text-xs leading-relaxed text-text-muted">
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
    <p role="status" className="flex flex-wrap items-center gap-x-2 text-xs text-text-muted">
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
      {/* The prompt went out all the same, saying it names no history (`lib/prompt-history.ts`). */}
      {outcome.historyNotice !== null && (
        <span className="basis-full">{outcome.historyNotice}</span>
      )}
    </p>
  );
}

/** A pull request's reviews made here: the newest always, the rest behind a fold. */
function QueueReviews({
  reviews,
  now,
}: {
  reviews: readonly QueueReview[];
  now: Date;
}): ReactElement {
  const openReviewByPath = useReviewStore((state) => state.openReviewByPath);
  const [unfolded, setUnfolded] = useState(false);
  const [newest, ...earlier] = reviews;
  const shown = unfolded ? reviews : newest === undefined ? [] : [newest];

  return (
    // `-mr-2` so a review's own text ends where its pull request's age does.
    <div className="-mr-2 ml-1 flex flex-col border-l border-foreground/8 pl-2">
      {shown.map((entry) => (
        <button
          key={entry.review.path}
          type="button"
          onClick={() => void openReviewByPath(entry.review.path)}
          className="flex w-full flex-col gap-0.5 rounded-lg px-2 py-1 text-left outline-none hover:bg-border/40 focus-visible:ring-2 focus-visible:ring-ring"
        >
          <RecentReviewLines review={entry.review} now={now} subject={coverageNote(entry.covers)} />
        </button>
      ))}
      {earlier.length > 0 && (
        <button
          type="button"
          aria-expanded={unfolded}
          onClick={() => setUnfolded(!unfolded)}
          className="flex items-center gap-1 self-start rounded-md px-2 py-0.5 text-xs text-text-muted outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
        >
          <ChevronRight
            aria-hidden="true"
            className={cn(
              "size-3.5 transition-transform duration-(--duration-fast)",
              unfolded && "rotate-90",
            )}
          />
          {earlier.length === 1 ? "1 earlier review" : `${earlier.length} earlier reviews`}
        </button>
      )}
    </div>
  );
}
