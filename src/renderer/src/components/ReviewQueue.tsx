import { useEffect, useRef, useState, type ReactElement } from "react";
import { Check, ChevronRight, Copy, ExternalLink, LoaderCircle } from "lucide-react";
import type { GitHubQueue, GitHubQueueFailure } from "../../../shared/github-ipc";
import { pullRequestUrl, type PullRequest } from "../../../shared/pull-request";
import type { PreparedPullRequest, PullRequestBase } from "../../../shared/pull-request-ipc";
import type { QueueReview, QueueRow } from "../../../shared/review-queue";
import { WithSettingsLink } from "@/components/GitHubSettingsLink";
import { RecentReviewLines } from "@/components/RecentReviewLines";
import { START_INSET, StartHeading } from "@/components/StartChrome";
import { Button } from "@/components/ui/button";
import { TooltipHint } from "@/components/ui/tooltip";
import { useCopyFeedback } from "@/lib/copy-feedback";
import { queueFailureMessage } from "@/lib/github-failure-message";
import { refetchFailureWords } from "@/lib/pull-request-failure-message";
import { fetchWaitsFor } from "@/lib/pull-request-moved";
import { openPullRequestHint } from "@/lib/pull-request-names";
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
import type { Loadable } from "@/stores/pull-request-facts";
import {
  promptHistoryFor,
  refetchKey,
  usePullRequestStore,
  validBase,
} from "@/stores/pull-request";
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
// stop it: the prompt says there is none, and the row says so after its Copy again. The prompt is copied only while the start screen is still up, the dialog's
// rule: a fetch that finishes after the reader left must not overwrite what they copied since.
// When there is no base branch to fetch against, or no checkout known, Review Pull Request… opens
// on that pull request, because it is the place that asks. Any other failure is one quiet sentence
// on the row, in the overview's words for the same fetch. One fetch runs at a time, so while one
// runs every other row's button says what it waits for and the rest of each row stays usable.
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
                  onAct={(action) => act(row, action)}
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
          void copyPrompt(row, action, base, answer.prepared, settle);
          break;
        }
      }
    });
  };

  /** The fetched pull request's history written, its prompt built with it, kept on the row and
   * copied. */
  async function copyPrompt(
    row: QueueRow,
    action: QueueAction,
    base: PullRequestBase,
    prepared: PreparedPullRequest,
    settle: (outcome: RowOutcome | null) => void,
  ): Promise<void> {
    settle({ kind: "preparing" });
    const history = await promptHistoryFor(row.item.pullRequest);
    const prompt = queuePrompt(action, row.item.pullRequest, base, prepared, history.value, {
      review: reviewTemplate,
      reReview: reReviewTemplate,
    });
    const historyNotice = history.notice;
    settle({ kind: "prompt", prompt, onClipboard: false, historyNotice });
    if (mounted.current) {
      navigator.clipboard.writeText(prompt).then(
        () => settle({ kind: "prompt", prompt, onClipboard: true, historyNotice }),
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
  onAct: (action: QueueAction) => void;
};

/** One pull request and its reviews. Not a button itself: its name, its action and its reviews
 * are, each its own stop. */
function QueueRowView({ row, now, outcome, onAct }: QueueRowViewProps): ReactElement {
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
  const action = queueAction(standing);
  const phrase = standingPhrase(standing);
  const hint = openPullRequestHint(pr);

  return (
    <div className="flex flex-col gap-1 px-2.5 py-1.5">
      <div className="flex min-w-0 flex-col gap-0.5">
        {/* The age at the right of line one on every row, so the ages of a band line up whether
            or not a row has a button. */}
        <span className="flex w-full min-w-0 items-baseline gap-3">
          <TooltipHint content={item.title} whenTruncated side="top" align="start">
            <span className="min-w-0 flex-1 truncate text-sm text-foreground">{item.title}</span>
          </TooltipHint>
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
            <TooltipHint
              content={
                waitsFor ??
                (action.kind === "review"
                  ? "Fetches the pull request into its worktree and copies a prompt for your agent to review it."
                  : "Fetches the new commits into the pull request's worktree and copies a prompt for your agent to review what changed since your review.")
              }
              side="top"
              align="end"
            >
              <Button
                variant="outline"
                size="xs"
                // `aria-disabled` while it waits, not `disabled`: a disabled button takes no
                // pointer events, and the tooltip that says what it waits for would never open
                // (the moved callout's reason).
                className={cn(
                  "ml-auto shrink-0",
                  waitsFor !== null && !busy && "cursor-default opacity-50",
                )}
                disabled={busy}
                aria-disabled={waitsFor !== null}
                onClick={() => {
                  if (waitsFor === null) {
                    onAct(action);
                  }
                }}
              >
                {busy && <LoaderCircle className="animate-spin" />}
                {busyLabel(fetching, preparing) ?? actionLabel(action)}
              </Button>
            </TooltipHint>
          )}
        </span>
      </div>
      {outcome !== null && outcome.kind !== "preparing" && (
        <RowOutcomeLine outcome={outcome} pr={pr} />
      )}
      {row.reviews.length > 0 && <QueueReviews reviews={row.reviews} now={now} />}
    </div>
  );
}

/** What a busy row's button says: the fetch, then the prompt being made. Null when it is not
 * busy and says its action. */
function busyLabel(fetching: boolean, preparing: boolean): string | null {
  if (fetching) {
    return "Fetching…";
  }
  return preparing ? "Preparing…" : null;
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
