import type { ReactElement, ReactNode } from "react";
import { ArrowUpDown, GitBranch, GitCompare, GitCompareArrows, History } from "lucide-react";
import { assertNever } from "../../../shared/assert";
import type { DiffSelection, LogEntry, ReviewRef } from "../../../shared/git";
import { SpacedParts } from "@/components/SpacedParts";
import { BranchField } from "@/components/BranchField";
import { CommitBrushList } from "@/components/CommitBrushList";
import { GitFailureText } from "@/components/GitFailureText";
import { RAIL_GLYPH, RailFoot, RailNote, RailSection } from "@/components/rail";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { TooltipHint } from "@/components/ui/tooltip";
import { OpenPullRequestIconButton } from "@/components/OpenOnGitHub";
import { reviewRangeLabel } from "@/lib/pull-request-names";
import { usePullRequestFacts } from "@/lib/use-pull-request-facts";
import { shortRef } from "@/lib/refs";
import {
  brushBounds,
  commitRangeLabel,
  commitSelectionLabel,
  reviewSubrangeExtent,
  type BrushRange,
} from "@/lib/selection";
import { cn } from "@/lib/utils";
import { selectActiveSlice, useReviewStore } from "@/stores/review";

function useSelectionLabel(): readonly string[] {
  const selection = useReviewStore((state) => selectActiveSlice(state)?.selection ?? null);
  const base = useReviewStore((state) => selectActiveSlice(state)?.base ?? null);
  const head = useReviewStore((state) => selectActiveSlice(state)?.head ?? null);
  const brush = useReviewStore((state) => selectActiveSlice(state)?.brush ?? null);
  const reviewOrigin = useReviewStore((state) => selectActiveSlice(state)?.reviewOrigin ?? null);
  const reviewSubrange = useReviewStore(
    (state) => selectActiveSlice(state)?.reviewSubrange ?? null,
  );
  const entries = useReviewStore((state) => {
    const log = selectActiveSlice(state)?.log ?? null;
    return log !== null && log.phase === "loaded" ? log.entries : null;
  });
  const facts = usePullRequestFacts(reviewOrigin?.pr ?? null);
  const info = facts?.info.phase === "loaded" ? facts.info.value : null;

  if (reviewOrigin !== null) {
    const named = reviewRangeLabel(reviewOrigin.pr, reviewOrigin.base, reviewOrigin.head, info);
    const extent = reviewExtent(entries, brush, reviewSubrange);
    return extent === null || extent.selected === extent.total
      ? named
      : [...named, `${extent.selected} of ${extent.total} commits`];
  }
  if (entries !== null && brush !== null) {
    if (base !== null && head !== null) {
      const extent = brushExtent(entries, brush);
      return extent.selected === extent.total
        ? [`${base} → ${head}`]
        : [`${base} → ${head}`, `${extent.selected} of ${extent.total} commits`];
    }
    return [commitRangeLabel(entries, brush)];
  }
  return [describeSelection(selection, entries)];
}

type LogListProps = { foot: ReactNode; emptyMessage: string };

function LogList({ foot, emptyMessage }: LogListProps): ReactElement {
  const log = useReviewStore((state) => selectActiveSlice(state)?.log ?? null);
  const brush = useReviewStore((state) => selectActiveSlice(state)?.brush ?? null);
  if (log === null || log.phase === "loading") {
    return <SourceSkeleton />;
  }
  if (log.phase === "failed") {
    return (
      <RailNote>
        <GitFailureText failure={log.failure} />
      </RailNote>
    );
  }
  return (
    <CommitBrushList entries={log.entries} brush={brush} foot={foot} emptyMessage={emptyMessage} />
  );
}

function reviewExtent(
  entries: LogEntry[] | null,
  brush: BrushRange | null,
  reviewSubrange: Parameters<typeof reviewSubrangeExtent>[1] | null,
): CommitExtent | null {
  if (entries === null) {
    return null;
  }
  if (brush !== null) {
    return brushExtent(entries, brush);
  }
  return reviewSubrange === null ? null : reviewSubrangeExtent(entries, reviewSubrange);
}

type CommitExtent = { selected: number; total: number };

function brushExtent(entries: LogEntry[], brush: BrushRange): CommitExtent {
  const { top, bottom } = brushBounds(brush);
  return { selected: bottom - top + 1, total: entries.length };
}

function refRange(base: ReviewRef, head: ReviewRef): string {
  return `${shortRef(base)} → ${shortRef(head)}`;
}

function describeSelection(selection: DiffSelection | null, entries: LogEntry[] | null): string {
  if (selection === null) {
    return "Select a diff";
  }
  switch (selection.kind) {
    case "branches":
      return `${selection.base} → ${selection.head}`;
    case "reviewRefs":
      return refRange(selection.base, selection.head);
    case "uncommitted":
    case "commitRange":
    case "commitRangeWithUncommitted":
      return commitSelectionLabel(entries, selection);
    default:
      return assertNever(selection);
  }
}

type SelectionRowProps = {
  expanded: boolean;
  onToggle: () => void;
  locked: boolean;
};

export function SelectionRow({ expanded, onToggle, locked }: SelectionRowProps): ReactElement {
  const label = useSelectionLabel();

  return (
    <RailSection
      data-diff-section
      expanded={locked ? null : expanded}
      aria-expanded={expanded}
      disabled={locked}
      onSelect={onToggle}
      bordered={true}
      icon={<GitCompare aria-hidden="true" className={RAIL_GLYPH} />}
      action={<OpenPullRequestIconButton />}
    >
      <TooltipHint content={label.join(", ")} whenTruncated side="bottom" align="start">
        <span className="min-w-0 truncate">
          <SpacedParts parts={label} restClassName="text-text-faint" />
        </span>
      </TooltipHint>
    </RailSection>
  );
}

function SourceSkeleton(): ReactElement {
  return (
    <div aria-hidden="true" className="flex flex-col">
      {SKELETON_WIDTHS.map((width, index) => (
        <span key={index} className="flex h-11 shrink-0 items-center px-2">
          <Skeleton className={cn("h-3.5 bg-border", width)} />
        </span>
      ))}
    </div>
  );
}

const SKELETON_WIDTHS: string[] = ["w-3/4", "w-1/2", "w-5/6", "w-2/3", "w-4/5", "w-1/2"];

function RangeFields(): ReactElement | null {
  const branches = useReviewStore((state) => selectActiveSlice(state)?.branches ?? null);
  const head = useReviewStore((state) => selectActiveSlice(state)?.head ?? null);
  const base = useReviewStore((state) => selectActiveSlice(state)?.base ?? null);
  const setHead = useReviewStore((state) => state.setHead);
  const setBase = useReviewStore((state) => state.setBase);
  const swapBranches = useReviewStore((state) => state.swapBranches);

  if (branches === null || branches.phase === "loading") {
    return null;
  }
  if (branches.phase === "failed") {
    return (
      <RailNote>
        <GitFailureText failure={branches.failure} />
      </RailNote>
    );
  }
  const list = branches.list.branches;
  if (list.length === 0) {
    return null;
  }
  return (
    <div className="flex shrink-0 flex-col gap-2 px-2 pt-2 pb-2.5">
      <BranchField
        label="Branch"
        icon={<GitBranch aria-hidden="true" />}
        branches={list}
        value={head ?? branches.list.currentBranch}
        onChange={setHead}
      />
      <BranchField
        label="Compare to"
        icon={<GitCompareArrows aria-hidden="true" />}
        placeholder="Nothing — its own history"
        branches={list}
        value={base}
        onChange={setBase}
        onClear={base === null ? undefined : () => setBase(null)}
        action={
          base === null ? undefined : (
            <TooltipHint content="Swap the two refs" side="left" align="center">
              <Button
                variant="chrome"
                size="icon-xs"
                onClick={() => swapBranches()}
                aria-label="Swap the two refs"
                className="-my-1 text-text-muted"
              >
                <ArrowUpDown aria-hidden="true" />
              </Button>
            </TooltipHint>
          )
        }
      />
    </div>
  );
}

function CommitList(): ReactElement {
  const base = useReviewStore((state) => selectActiveSlice(state)?.base ?? null);
  return (
    <LogList
      foot={
        <RailFoot>
          {base === null
            ? "Drag or shift-click to select a range"
            : "Drag or shift-click to narrow it"}
        </RailFoot>
      }
      emptyMessage={
        base === null ? "No commits and a clean working tree." : "No commits between these refs."
      }
    />
  );
}

function ReviewCommitsSection(): ReactElement {
  const reviewSubrange = useReviewStore(
    (state) => selectActiveSlice(state)?.reviewSubrange ?? null,
  );
  const resetReviewSubrange = useReviewStore((state) => state.resetReviewSubrange);

  return (
    <>
      <RailSection
        expanded={null}
        onSelect={() => resetReviewSubrange()}
        bordered={false}
        icon={<History aria-hidden="true" className={RAIL_GLYPH} />}
        action={
          reviewSubrange === null ? undefined : (
            <Button
              variant="chrome"
              size="sm"
              className="shrink-0"
              onClick={() => resetReviewSubrange()}
            >
              Full diff
            </Button>
          )
        }
      >
        Commits
      </RailSection>
      <LogList
        foot={<RailFoot>Drag or shift-click to narrow to a range</RailFoot>}
        emptyMessage="This review spans no commits to narrow."
      />
    </>
  );
}

function ReviewSelectionPanel(): ReactElement | null {
  const sessionId = useReviewStore((state) => selectActiveSlice(state)?.id ?? null);
  const origin = useReviewStore((state) => selectActiveSlice(state)?.reviewOrigin ?? null);
  const frozen = useReviewStore(
    (state) => selectActiveSlice(state)?.reviewDiff?.kind === "frozenPatch",
  );
  const locateReviewRepository = useReviewStore((state) => state.locateReviewRepository);

  if (origin === null || sessionId === null) {
    return null;
  }
  return (
    <section aria-label="Review diff" className="flex min-h-0 flex-1 flex-col">
      {frozen ? (
        <>
          <RailNote>
            This review carries a frozen patch; locate the repository to expand context and narrow
            to commits.
          </RailNote>
          <div className="px-2">
            <Button
              variant="chrome"
              size="sm"
              onClick={() => void locateReviewRepository({ kind: "session", sessionId })}
            >
              Locate repository…
            </Button>
          </div>
        </>
      ) : (
        <ReviewCommitsSection />
      )}
    </section>
  );
}

export function SelectionPanel(): ReactElement | null {
  const hasSession = useReviewStore((state) => selectActiveSlice(state) !== null);
  const isReview = useReviewStore((state) => selectActiveSlice(state)?.reviewOrigin != null);

  if (!hasSession) {
    return null;
  }
  if (isReview) {
    return <ReviewSelectionPanel />;
  }
  return <RepoSelectionPanel />;
}

function RepoSelectionPanel(): ReactElement {
  return (
    <section aria-label="Diff selection" className="flex min-h-0 flex-1 flex-col">
      <RangeFields />
      <CommitList />
    </section>
  );
}
