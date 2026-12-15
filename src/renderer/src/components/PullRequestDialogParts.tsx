import { type ReactElement, type ReactNode } from "react";
import { LoaderCircle } from "lucide-react";
import type { PullRequestFailure } from "../../../shared/pull-request-ipc";
import { Button } from "@/components/ui/button";
import { pullRequestFailureMessage } from "@/lib/pull-request-failure-message";
import { usePullRequestStore } from "@/stores/pull-request";

export function Problem({ children }: { children: ReactNode }): ReactElement {
  return (
    <p role="alert" className="text-sm leading-snug text-destructive">
      {children}
    </p>
  );
}

export const PATH_MAX = 44;

export function Spinner(): ReactElement {
  return <LoaderCircle aria-hidden="true" className="animate-spin" />;
}

export function CancelButton(): ReactElement {
  const cancel = usePullRequestStore((state) => state.cancel);
  const cancelling = usePullRequestStore((state) => state.cancelling);
  return (
    <Button
      variant="ghost"
      className="shrink-0"
      disabled={cancelling}
      onClick={() => void cancel()}
    >
      {cancelling ? "Cancelling…" : "Cancel"}
    </Button>
  );
}

export function CancelNote(): ReactElement | null {
  const cancelling = usePullRequestStore((state) => state.cancelling);
  return cancelling ? (
    <p className="text-xs text-text-muted">
      Stopping. If the worktree is already being checked out, that finishes first, so it is never
      left half-made.
    </p>
  ) : null;
}

export function FailureLine({ failure }: { failure: PullRequestFailure }): ReactElement {
  return failure.code === "cancelled" ? (
    <p className="text-sm text-text-muted">{pullRequestFailureMessage(failure)}</p>
  ) : (
    <Problem>{pullRequestFailureMessage(failure)}</Problem>
  );
}
