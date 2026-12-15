import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactElement,
  type RefObject,
} from "react";
import { Search } from "lucide-react";
import { splitArchived } from "../../../shared/archive";
import type { GitFailure } from "../../../shared/git";
import type { RecentReview } from "../../../shared/review-ipc";
import type { BranchRow } from "../../../shared/local-branches";
import type { PastedEntry, PastedPullRequest } from "@/lib/pasted-pull-request";
import { reviewsOf, type QueueRow } from "../../../shared/review-queue";
import { ArchiveUndo } from "@/components/Archive";
import { BranchesSection } from "@/components/BranchRows";
import { GitFailureText } from "@/components/GitFailureText";
import { ReviewsColumn } from "@/components/ReviewHistory";
import { PullRequestsColumn } from "@/components/ReviewQueue";
import { filterBranchRows } from "@/lib/branch-rows";
import { filterRecents } from "@/lib/recent-reviews";
import { accountView } from "@/lib/github-connection";
import { useCoarseNow } from "@/lib/use-coarse-now";
import { useQueueSeen } from "@/lib/use-queue-seen";
import { usePastedPullRequest, useStartBranches, useStartQueue } from "@/lib/use-start-screen";
import { useGitHubStore } from "@/stores/github";
import { useRecentReviewsStore } from "@/stores/recent-reviews";
import { useReviewStore } from "@/stores/review";

const NARROW_QUERY = "(max-width: 1023px)";

type StartScreenProps = {
  failure: GitFailure | null;
};

export function StartScreen({ failure }: StartScreenProps): ReactElement {
  const booted = useReviewStore((state) => state.boot === "ready");
  const sessionCount = useReviewStore((state) => Object.keys(state.sessions).length);
  const refreshRecents = useRecentReviewsStore((state) => state.refresh);
  const reviews = useRecentReviewsStore((state) => state.reviews);
  const pickerOpen = useRecentReviewsStore((state) => state.open);
  const view = accountView(useGitHubStore((state) => state.status));
  const login = view.kind === "connected" ? view.login : null;
  const now = useCoarseNow();
  const compact = useMediaQuery(NARROW_QUERY);
  const [query, setQuery] = useState("");
  const pageRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    void refreshRecents();
  }, [refreshRecents, sessionCount]);
  const { branches, archivedBranches } = useStartBranches(sessionCount, now);
  const { queue, rows, archivedRows } = useStartQueue(login, now);
  const listed = useMemo(() => splitArchived(reviews), [reviews]);
  const searching = query.trim() !== "";
  const { pastedPr, pasted } = usePastedPullRequest({ query, login, rows, now });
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

  if (!booted) {
    return <div className="h-full bg-background" />;
  }

  const hasSearch = listed.shown.length > 0 || branches.length > 0 || view.kind === "connected";

  return (
    <div ref={pageRef} className="relative flex h-full flex-col bg-background">
      <div className="mx-auto w-full max-w-[1160px] shrink-0 px-[18px] pt-3 pb-1 lg:px-8 lg:pt-[18px] lg:pb-1.5">
        {hasSearch && (
          <StartSearch
            label={searchLabel(view.kind === "connected", branches.length > 0)}
            query={query}
            pasted={pastedPr !== null}
            pageRef={pageRef}
            onQuery={setQuery}
          />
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
            pasted={pastedEntry(pasted)}
            searching={searching}
            now={now}
            compact={compact}
          />
        </div>
        <div className="min-h-0 overflow-y-auto border-l border-border pt-2.5 pr-[18px] pb-5 pl-4 lg:pt-3.5 lg:pr-8 lg:pb-8 lg:pl-7">
          <StartReviews
            searching={searching}
            reviews={searching ? reviewMatches : listed.shown}
            archived={listed.archived}
            branches={shownBranches}
            archivedBranches={archivedBranches}
            now={now}
            connected={view.kind === "connected"}
          />
        </div>
      </div>
      {!pickerOpen && <ArchiveUndo placement="floating" />}
    </div>
  );
}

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

type StartSearchProps = {
  label: string;
  query: string;
  pasted: boolean;
  pageRef: RefObject<HTMLDivElement | null>;
  onQuery: (query: string) => void;
};

function searchLabel(connected: boolean, hasBranches: boolean): string {
  if (connected) {
    return "Search, or paste a pull request link";
  }
  return hasBranches ? "Search reviews and branches" : "Search reviews";
}

function StartSearch({ label, query, pasted, pageRef, onQuery }: StartSearchProps): ReactElement {
  const onKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>): void => {
    switch (event.key) {
      case "ArrowDown":
        event.preventDefault();
        pageRef.current?.querySelector<HTMLElement>("[data-start-row]")?.focus();
        break;
      case "Enter":
        if (pasted) {
          event.preventDefault();
          pageRef.current?.querySelector<HTMLElement>("[data-row-primary]")?.click();
        }
        break;
      case "Escape":
        if (query !== "") {
          event.preventDefault();
          onQuery("");
        }
        break;
      default:
        break;
    }
  };
  return (
    <label className="flex h-[34px] items-center gap-2 rounded-[9px] bg-field px-3 text-text-faint transition-colors duration-120 focus-within:bg-foreground/[0.06] focus-within:text-muted-foreground focus-within:ring-1 focus-within:ring-foreground/10 focus-within:ring-inset">
      <Search aria-hidden="true" className="size-[15px] shrink-0" />
      <input
        type="text"
        autoComplete="off"
        spellCheck={false}
        aria-label={label}
        placeholder={label}
        value={query}
        onChange={(event) => onQuery(event.target.value)}
        onKeyDown={onKeyDown}
        className="h-full min-w-0 flex-1 bg-transparent text-base text-foreground outline-none placeholder:text-text-faint focus:placeholder:text-muted-foreground"
      />
    </label>
  );
}

type StartReviewsProps = {
  searching: boolean;
  reviews: readonly RecentReview[];
  archived: readonly RecentReview[];
  branches: readonly BranchRow[];
  archivedBranches: readonly BranchRow[];
  now: Date;
  connected: boolean;
};

function StartReviews({
  searching,
  reviews,
  archived,
  branches,
  archivedBranches,
  now,
  connected,
}: StartReviewsProps): ReactElement {
  return (
    <ReviewsColumn
      reviews={reviews}
      archived={searching ? [] : archived}
      searching={searching}
      now={now}
      branchesShown={branches.length > 0}
      branches={
        <BranchesSection
          rows={branches}
          archived={searching ? [] : archivedBranches}
          searching={searching}
          now={now}
          commandHint={!connected}
        />
      }
    />
  );
}

function pastedEntry(pasted: PastedPullRequest | null): PastedEntry | null {
  return pasted?.kind === "queued" ? null : pasted;
}
