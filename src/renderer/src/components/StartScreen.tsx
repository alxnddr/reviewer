import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactElement,
} from "react";
import { Search } from "lucide-react";
import type { GitFailure } from "../../../shared/git";
import { pullRequestKey } from "../../../shared/pull-request";
import { queueRows, type QueueRow } from "../../../shared/review-queue";
import { GitFailureText } from "@/components/GitFailureText";
import { ReviewsColumn } from "@/components/ReviewHistory";
import { PullRequestsColumn } from "@/components/ReviewQueue";
import { recheckGitHubConnection } from "@/lib/github-recheck";
import { filterRecents } from "@/lib/recent-reviews";
import { startConnection } from "@/lib/start-connection";
import { useCoarseNow } from "@/lib/use-coarse-now";
import { useQueueSeen } from "@/lib/use-queue-seen";
import { useGitHubStore } from "@/stores/github";
import { useRecentReviewsStore } from "@/stores/recent-reviews";
import { useReviewStore } from "@/stores/review";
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
  const gh = useGitHubStore((state) => state.status?.gh ?? null);
  const connection = startConnection(gh);
  const login = connection.kind === "connected" ? connection.login : null;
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
  // The queue, for the login gh is signed in as, when the screen is entered, when that login
  // changes, and whenever the store holds nothing for it (`unasked`): an ask for another login
  // leaves no entry for this one, and nothing else would ask again.
  const unasked = login !== null && queueFor(entry, login) === null;
  useEffect(() => {
    if (booted && login !== null) {
      void loadQueue(login);
    }
  }, [booted, login, unasked, loadQueue]);
  // Not connected: ask main to find gh again when the window comes to the front, the moment after
  // the reader typed `brew install gh` or `gh auth login` in Terminal.
  const notConnected = connection.kind === "notInstalled" || connection.kind === "notSignedIn";
  useEffect(() => {
    if (!notConnected) {
      return;
    }
    const onFocus = (): void => void recheckGitHubConnection();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [notConnected]);

  const queue = login === null ? null : queueFor(entry, login);
  const answer = queue?.phase === "loaded" ? queue.value : null;
  const rows = useMemo(
    () =>
      answer === null
        ? []
        : queueRows(answer, reviews, (pr) => presses[pullRequestKey(pr)] ?? null, now.getTime()),
    [answer, reviews, presses, now],
  );
  const searching = query.trim() !== "";
  const reviewMatches = useMemo(() => filterRecents(reviews, query), [reviews, query]);
  const rowMatches = useMemo(() => filterRows(rows, query), [rows, query]);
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

  const hasSearch = reviews.length > 0 || connection.kind === "connected";

  return (
    <div ref={pageRef} className="flex h-full flex-col bg-background">
      <div className="mx-auto w-full max-w-[1160px] shrink-0 px-[18px] pt-3 pb-1 lg:px-8 lg:pt-[18px] lg:pb-1.5">
        {hasSearch && (
          <label className="flex h-[34px] items-center gap-2 rounded-[9px] bg-muted px-3 text-text-faint focus-within:ring-2 focus-within:ring-ring">
            <Search aria-hidden="true" className="size-[15px] shrink-0" />
            <input
              type="text"
              autoComplete="off"
              spellCheck={false}
              aria-label={
                connection.kind === "connected"
                  ? "Search pull requests and reviews"
                  : "Search reviews"
              }
              placeholder={
                connection.kind === "connected"
                  ? "Search pull requests and reviews"
                  : "Search reviews"
              }
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={onFieldKeyDown}
              className="h-full min-w-0 flex-1 bg-transparent text-[13.5px] text-foreground outline-none placeholder:text-text-faint"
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
            connection={connection}
            queue={queue}
            rows={searching ? rowMatches : rows}
            searching={searching}
            now={now}
            compact={compact}
          />
        </div>
        <div className="min-h-0 overflow-y-auto border-l border-border pt-2.5 pr-[18px] pb-5 pl-4 lg:pt-3.5 lg:pr-8 lg:pb-8 lg:pl-7">
          <ReviewsColumn
            reviews={searching ? reviewMatches : reviews}
            searching={searching}
            now={now}
          />
        </div>
      </div>
    </div>
  );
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
