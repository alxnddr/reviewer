import type { ReactElement, ReactNode } from "react";
import { assertNever } from "../../../shared/assert";
import type { DiffSelection } from "../../../shared/git";
import type { EmptySoloReason } from "../../../shared/layers";
import { GitFailureText } from "@/components/GitFailureText";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import type { DiffState } from "@/lib/load-state";
import { useReviewStore } from "@/stores/review";

function LoadingState(): ReactElement {
  return (
    <div aria-label="Loading diff" className="flex h-full flex-col gap-2 p-6" role="status">
      <Skeleton className="mb-2 h-7 w-72 bg-border" />
      <Skeleton className="h-4 w-2/3 bg-border" />
      <Skeleton className="h-4 w-full bg-border" />
      <Skeleton className="h-4 w-5/6 bg-border" />
      <Skeleton className="h-4 w-3/4 bg-border" />
      <Skeleton className="mt-6 mb-2 h-7 w-56 bg-border" />
      <Skeleton className="h-4 w-4/5 bg-border" />
      <Skeleton className="h-4 w-full bg-border" />
      <Skeleton className="h-4 w-2/3 bg-border" />
    </div>
  );
}

type TerminalStateProps = {
  title: string | null;
  message: ReactNode;
  withOpenAction: boolean;
};

function TerminalState({ title, message, withOpenAction }: TerminalStateProps): ReactElement {
  const openRepository = useReviewStore((state) => state.openRepository);

  return (
    <div className="flex h-full flex-col items-center justify-center gap-4">
      <div className="max-w-96 text-center">
        {title !== null && <h2 className="text-base">{title}</h2>}
        <p className="mt-1 text-sm text-text-muted">{message}</p>
      </div>
      {withOpenAction && (
        <Button variant="outline" onClick={() => void openRepository()}>
          Open repository
        </Button>
      )}
    </div>
  );
}

function emptyDiffMessage(selection: DiffSelection | null): ReactNode {
  if (selection === null) {
    return "Nothing to select in this repository.";
  }
  if (selection.kind === "branches") {
    return `No changes between ${selection.base} and ${selection.head}.`;
  }
  return "No changes.";
}

type UnloadedDiff = Exclude<DiffState, { phase: "loaded" }>;

type DiffStatusProps = {
  diff: UnloadedDiff;
  selection: DiffSelection | null;
};

function diffStatusBody(diff: UnloadedDiff, selection: DiffSelection | null): ReactElement | null {
  switch (diff.phase) {
    case "idle":
      return null;
    case "loading":
      return <LoadingState />;
    case "failed":
      return (
        <TerminalState
          title="Diff unavailable"
          message={<GitFailureText failure={diff.failure} />}
          withOpenAction={true}
        />
      );
    case "empty":
      return (
        <TerminalState
          title={null}
          message={emptyDiffMessage(selection)}
          withOpenAction={selection === null}
        />
      );
    case "unreadable":
      return (
        <TerminalState
          title="Diff unavailable"
          message="The diff could not be parsed."
          withOpenAction={true}
        />
      );
    default:
      return assertNever(diff);
  }
}

export function DiffStatus({ diff, selection }: DiffStatusProps): ReactElement | null {
  const body = diffStatusBody(diff, selection);
  return body === null ? null : <div className="h-full bg-diff-surface">{body}</div>;
}

type EmptySoloStateProps = {
  reason: EmptySoloReason;
  intro: ReactNode;
  unplaceableBar: ReactNode;
  onShowAll: () => void;
};

export function EmptySoloState({
  reason,
  intro,
  unplaceableBar,
  onShowAll,
}: EmptySoloStateProps): ReactElement {
  return (
    <div className="flex h-full flex-col">
      <div className="flex min-h-0 flex-1 flex-col bg-diff-surface">
        {intro}
        {unplaceableBar}
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-4">
          <div className="max-w-96 text-center">
            <h2 className="text-base">
              {reason === "empty" ? "Nothing to show for this layer" : "Layer not in this diff"}
            </h2>
            <p className="mt-1 text-sm text-text-muted">
              {reason === "empty"
                ? "This layer points at no code."
                : "This layer’s files are no longer in the current diff."}
            </p>
          </div>
          <Button variant="outline" onClick={onShowAll}>
            Show all files
          </Button>
        </div>
      </div>
    </div>
  );
}
