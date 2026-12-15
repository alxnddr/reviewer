import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactElement,
} from "react";
import { Search } from "lucide-react";
import type { CommandRun } from "../../../shared/agent-command-ipc";
import { splitArchived } from "../../../shared/archive";
import { branchRows, type BranchRow } from "../../../shared/local-branches";
import { localBranchKey, type LocalBranch } from "../../../shared/local-branches-ipc";
import type { GitFailure } from "../../../shared/git";
import { autoPress, type AutoStart } from "../../../shared/auto-review";
import { pullRequestKey, samePullRequest, type PullRequest } from "../../../shared/pull-request";
import {
  queueRows,
  reviewsOf,
  type QueuePress,
  type QueueRow,
  type QueueRun,
} from "../../../shared/review-queue";
import { ArchiveUndo } from "@/components/Archive";
import { BranchesSection } from "@/components/BranchRows";
import { GitFailureText } from "@/components/GitFailureText";
import { ReviewsColumn } from "@/components/ReviewHistory";
import { PullRequestsColumn } from "@/components/ReviewQueue";
import { filterBranchRows } from "@/lib/branch-rows";
import { filterRecents } from "@/lib/recent-reviews";
import { accountView } from "@/lib/github-connection";
import { FOCUS_REFRESH_MS } from "@/lib/focus-refresh";
import { pastedPullRequest, readStartField } from "@/lib/pasted-pull-request";
import { useCoarseNow } from "@/lib/use-coarse-now";
import { useQueueSeen } from "@/lib/use-queue-seen";
import { runFor, runForTarget, runIsOut, useAgentCommandStore } from "@/stores/agent-command";
import { useLocalBranchesStore } from "@/stores/local-branches";
import { useGitHubStore } from "@/stores/github";
import { factsKey, usePullRequestFactsStore } from "@/stores/pull-request-facts";
import { useRecentReviewsStore } from "@/stores/recent-reviews";
import { useReviewStore } from "@/stores/review";
import { useQueueWatchStore } from "@/stores/queue-watch";
import { queueFor, useReviewQueueStore } from "@/stores/review-queue";

// What the window is when it holds no review: two columns under one search field. Left, wide,
// the reader's pull requests (or, while gh is not connected, the way to connect it); right,
// narrow, the newest reviews and the two errands that are not about a pull request. The layout is
// decided from gh's state once main has said it, and the left column is held blank before that,
// so the page never rearranges under the reader.

/** The window width under which the reviews column narrows to a fixed 232px. */
const NARROW_QUERY = "(max-width: 1023px)";

type StartScreenProps = {
  /** A failed open has no session pane to report in; this screen carries it. */
  failure: GitFailure | null;
};

export function StartScreen({ failure }: StartScreenProps): ReactElement {
  const booted = useReviewStore((state) => state.boot === "ready");
  const sessionCount = useReviewStore((state) => Object.keys(state.sessions).length);
  const refreshRecents = useRecentReviewsStore((state) => state.refresh);
  const reviews = useRecentReviewsStore((state) => state.reviews);
  const loadQueue = useReviewQueueStore((state) => state.load);
  const entry = useReviewQueueStore((state) => state.entry);
  const presses = useReviewQueueStore((state) => state.presses);
  const autoStart = useQueueWatchStore((state) => state.auto?.last ?? null);
  const runs = useAgentCommandStore((state) => state.runs);
  const view = accountView(useGitHubStore((state) => state.status));
  const login = view.kind === "connected" ? view.login : null;
  const now = useCoarseNow();
  const compact = useMediaQuery(NARROW_QUERY);
  // Local, not in the store: every start tab keeps its own half-typed query.
  const [query, setQuery] = useState("");
  const pageRef = useRef<HTMLDivElement>(null);

  // The reviews on disk, read when the screen is entered and again when a review arrives as a tab
  // (`rvw emit` while the reader looks), so its pull request's row turns to Ready.
  useEffect(() => {
    void refreshRecents();
  }, [refreshRecents, sessionCount]);
  // The reader's branches, when the screen is entered, and past main's memo when a review arrives.
  const loadBranches = useLocalBranchesStore((state) => state.load);
  const refreshBranches = useLocalBranchesStore((state) => state.refresh);
  const branchScan = useLocalBranchesStore((state) => state.scan);
  const arrivals = useRef<number | null>(null);
  useEffect(() => {
    if (arrivals.current === null) {
      void loadBranches();
    } else if (arrivals.current !== sessionCount) {
      void refreshBranches();
    }
    arrivals.current = sessionCount;
  }, [sessionCount, loadBranches, refreshBranches]);
  // The queue, for the login gh is signed in as, when the screen is entered, when that login
  // changes, and whenever the store holds nothing for it (`unasked`): an ask for another login
  // leaves no entry for this one, and nothing else would ask again.
  const unasked = login !== null && queueFor(entry, login) === null;
  useEffect(() => {
    if (booted && login !== null) {
      void loadQueue(login);
    }
  }, [booted, login, unasked, loadQueue]);
  const queue = login === null ? null : queueFor(entry, login);
  const answer = queue?.phase === "loaded" ? queue.value : null;
  // Archived pull requests and reviews leave their lists for the columns' Archived entries; the
  // queue still joins every review, so archiving a review does not change its pull request's stage.
  const [rows, archivedRows] = useMemo(() => {
    if (answer === null) {
      return [[], []];
    }
    const items = splitArchived(answer.items);
    const rowsOf = (part: typeof answer.items): QueueRow[] =>
      queueRows(
        { ...answer, items: part },
        reviews,
        (pr) => newestPress(presses[pullRequestKey(pr)] ?? null, autoPressFor(autoStart, pr)),
        (pr) => queueRun(runs, pr),
        now.getTime(),
      );
    return [rowsOf(items.shown), rowsOf(items.archived)];
  }, [answer, reviews, presses, autoStart, runs, now]);
  const listed = useMemo(() => splitArchived(reviews), [reviews]);
  const pickerOpen = useRecentReviewsStore((state) => state.open);
  const [branches, archivedBranches] = useMemo(() => {
    if (branchScan.phase !== "loaded") {
      return [[], []];
    }
    const scan = branchScan.value;
    const split = splitArchived(scan.branches);
    const rowsOf = (part: LocalBranch[]): BranchRow[] =>
      branchRows(
        { ...scan, branches: part },
        reviews,
        (branch) => presses[localBranchKey(branch.repo, branch.name)] ?? null,
        (branch) => branchRun(runs, branch),
        now.getTime(),
      );
    return [rowsOf(split.shown), rowsOf(split.archived)];
  }, [branchScan, reviews, presses, runs, now]);
  const searching = query.trim() !== "";
  const field = useMemo(() => readStartField(query), [query]);
  const pastedPr = field.kind === "pullRequest" ? field.pr : null;
  const loadFacts = usePullRequestFactsStore((state) => state.load);
  const refreshFacts = usePullRequestFactsStore((state) => state.refresh);
  const pastedInfo = usePullRequestFactsStore((state) =>
    pastedPr === null ? null : (state.facts[factsKey(pastedPr)]?.info ?? null),
  );
  // GitHub is asked about a pasted pull request once, and again when its answer is as old as the
  // focus refresh allows, since the head it holds decides the row's stage.
  useEffect(() => {
    if (login === null || pastedPr === null) {
      return;
    }
    const info = usePullRequestFactsStore.getState().facts[factsKey(pastedPr)]?.info;
    if (info?.phase === "loaded" && Date.now() - info.fetchedAt >= FOCUS_REFRESH_MS) {
      void refreshFacts(pastedPr, null);
    } else {
      void loadFacts(pastedPr);
    }
  }, [login, pastedPr, loadFacts, refreshFacts]);
  const pasted = useMemo(
    () =>
      pastedPr === null
        ? null
        : pastedPullRequest(pastedPr, {
            connected: login !== null,
            rows,
            info: pastedInfo,
            recents: reviews,
            press: presses[pullRequestKey(pastedPr)] ?? null,
            run: queueRun(runs, pastedPr),
            now: now.getTime(),
          }),
    [pastedPr, login, rows, pastedInfo, reviews, presses, runs, now],
  );
  const reviewMatches = useMemo(
    () =>
      pastedPr === null ? filterRecents(listed.shown, query) : reviewsOf(listed.shown, pastedPr),
    [listed, query, pastedPr],
  );
  const rowMatches = useMemo(() => filterRows(rows, query), [rows, query]);
  const shownBranches = useMemo(() => filterBranchRows(branches, query), [branches, query]);
  const matchedRows = searching ? rowMatches : rows;
  const shownRows = pasted?.kind === "queued" ? pasted.rows : matchedRows;
  useQueueSeen(queue, login !== null && !searching);

  // Nothing until the store has answered: a relaunch that restores a session resolves within a
  // frame or two, and a "nothing open" screen in front of three restored tabs would be a lie.
  if (!booted) {
    return <div className="h-full bg-background" />;
  }

  const onFieldKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>): void => {
    switch (event.key) {
      case "ArrowDown":
        event.preventDefault();
        pageRef.current?.querySelector<HTMLElement>("[data-start-row]")?.focus();
        break;
      case "Enter":
        // A pasted address draws one pull request; Enter takes its row's one action.
        if (pastedPr !== null) {
          event.preventDefault();
          pageRef.current?.querySelector<HTMLElement>("[data-row-primary]")?.click();
        }
        break;
      case "Escape":
        if (query !== "") {
          event.preventDefault();
          setQuery("");
        }
        break;
      default:
        break;
    }
  };

  const hasSearch = listed.shown.length > 0 || branches.length > 0 || view.kind === "connected";
  const fieldLabel =
    view.kind === "connected"
      ? "Search, or paste a pull request link"
      : branches.length > 0
        ? "Search reviews and branches"
        : "Search reviews";

  return (
    <div ref={pageRef} className="relative flex h-full flex-col bg-background">
      <div className="mx-auto w-full max-w-[1160px] shrink-0 px-[18px] pt-3 pb-1 lg:px-8 lg:pt-[18px] lg:pb-1.5">
        {hasSearch && (
          <label className="flex h-[34px] items-center gap-2 rounded-[9px] bg-field px-3 text-text-faint transition-colors duration-120 focus-within:bg-foreground/[0.06] focus-within:text-muted-foreground focus-within:ring-1 focus-within:ring-foreground/10 focus-within:ring-inset">
            <Search aria-hidden="true" className="size-[15px] shrink-0" />
            <input
              type="text"
              autoComplete="off"
              spellCheck={false}
              aria-label={fieldLabel}
              placeholder={fieldLabel}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={onFieldKeyDown}
              className="h-full min-w-0 flex-1 bg-transparent text-base text-foreground outline-none placeholder:text-text-faint focus:placeholder:text-muted-foreground"
            />
          </label>
        )}
        {failure !== null && (
          <p className="mt-2 text-sm leading-relaxed text-text-muted">
            <GitFailureText failure={failure} />
          </p>
        )}
      </div>
      <div className="mx-auto grid min-h-0 w-full max-w-[1160px] flex-1 grid-cols-[minmax(0,1fr)_232px] lg:grid-cols-[minmax(0,1.7fr)_minmax(250px,1fr)]">
        <div className="min-h-0 overflow-y-auto px-[18px] pt-2.5 pb-5 lg:px-8 lg:pt-3.5 lg:pb-8">
          <PullRequestsColumn
            view={view}
            queue={queue}
            rows={shownRows}
            archived={searching ? [] : archivedRows}
            pasted={pasted?.kind === "queued" ? null : pasted}
            searching={searching}
            now={now}
            compact={compact}
          />
        </div>
        <div className="min-h-0 overflow-y-auto border-l border-border pt-2.5 pr-[18px] pb-5 pl-4 lg:pt-3.5 lg:pr-8 lg:pb-8 lg:pl-7">
          <ReviewsColumn
            reviews={searching ? reviewMatches : listed.shown}
            archived={searching ? [] : listed.archived}
            searching={searching}
            now={now}
            branchesShown={shownBranches.length > 0}
            branches={
              <BranchesSection
                rows={shownBranches}
                archived={searching ? [] : archivedBranches}
                searching={searching}
                now={now}
                commandHint={view.kind !== "connected"}
              />
            }
          />
        </div>
      </div>
      {!pickerOpen && <ArchiveUndo placement="floating" />}
    </div>
  );
}

/** The press main made when it reviewed `pr` automatically, or null. */
function autoPressFor(start: AutoStart | null, pr: PullRequest): QueuePress | null {
  return start !== null && samePullRequest(start.pullRequest, pr) ? autoPress(start) : null;
}

/** The later of the reader's press and main's, as one stage reads one press. */
function newestPress(mine: QueuePress | null, main: QueuePress | null): QueuePress | null {
  if (mine === null || main === null) {
    return mine ?? main;
  }
  return main.at > mine.at ? main : mine;
}

function queueRun(runs: Readonly<Record<string, CommandRun>>, pr: PullRequest): QueueRun | null {
  const run = runFor(runs, pr);
  return run === null ? null : { startedAt: Date.parse(run.startedAt), ended: !runIsOut(run) };
}

function branchRun(
  runs: Readonly<Record<string, CommandRun>>,
  branch: LocalBranch,
): QueueRun | null {
  const run = runForTarget(runs, { kind: "branch", repo: branch.repo, branch: branch.name });
  return run === null ? null : { startedAt: Date.parse(run.startedAt), ended: !runIsOut(run) };
}

/** The rows a query matches: every word somewhere in the title, the repository, the number or
 * the author. */
function filterRows(rows: readonly QueueRow[], query: string): readonly QueueRow[] {
  const words = query
    .toLowerCase()
    .split(/\s+/u)
    .filter((word) => word !== "");
  if (words.length === 0) {
    return rows;
  }
  return rows.filter((row) => {
    const { item } = row;
    const pr = item.pullRequest;
    const text =
      `${item.title} ${pr.owner}/${pr.repo} #${pr.number} ${item.author ?? ""}`.toLowerCase();
    return words.every((word) => text.includes(word));
  });
}

function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const list = window.matchMedia(query);
    const onChange = (): void => setMatches(list.matches);
    list.addEventListener("change", onChange);
    return () => list.removeEventListener("change", onChange);
  }, [query]);
  return matches;
}
