import { type ReactElement } from "react";
import { pullRequestLabel } from "../../../shared/pull-request";
import type { PullRequestWorktree } from "../../../shared/pull-request-ipc";
import { Button } from "@/components/ui/button";
import { OpenNamedPullRequestButton } from "@/components/OpenOnGitHub";
import { pullRequestFailureMessage } from "@/lib/pull-request-failure-message";
import { shortPath } from "@/lib/short-path";
import { usePullRequestStore } from "@/stores/pull-request";
import { PATH_MAX, Problem, Spinner } from "@/components/PullRequestDialogParts";

export function WorktreesSection(): ReactElement {
  const worktrees = usePullRequestStore((state) => state.worktrees);
  const removing = usePullRequestStore((state) => state.removing);
  const removeFailure = usePullRequestStore((state) => state.removeFailure);
  const removeWorktree = usePullRequestStore((state) => state.removeWorktree);
  const confirmingRemoval = usePullRequestStore((state) => state.confirmingRemoval);
  const askRemove = usePullRequestStore((state) => state.askRemove);
  const cancelRemove = usePullRequestStore((state) => state.cancelRemove);

  return (
    <section className="flex flex-col gap-2">
      <h3 className="text-xs text-text-muted">Worktrees</h3>
      {worktrees.phase !== "idle" && worktrees.rows.length === 0 ? (
        <p className="text-sm text-text-muted">
          {worktrees.phase === "loading"
            ? "Reading…"
            : "None yet. Each pull request fetched here gets one, kept until you remove it."}
        </p>
      ) : (
        <ul className="flex flex-col divide-y divide-border">
          {worktrees.rows.map((row) => (
            <WorktreeRow
              key={row.path}
              row={row}
              removing={removing === row.path}
              disabled={removing !== null}
              failure={
                removeFailure?.path === row.path
                  ? pullRequestFailureMessage(removeFailure.failure)
                  : null
              }
              confirming={confirmingRemoval === row.path}
              onAsk={() => askRemove(row.path)}
              onConfirm={() => void removeWorktree(row.path)}
              onKeep={cancelRemove}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

function worktreeState(row: PullRequestWorktree): string | null {
  if (row.checkout === null) {
    return "git does not list this as a worktree of its repository. If it is not needed, delete the folder by hand.";
  }
  if (row.locked !== null) {
    return `Locked by git${row.locked === "" ? "" : ` (${row.locked})`}, so a checkout into it may not have finished. Reviewer leaves it alone.`;
  }
  switch (row.changes) {
    case "uncommitted":
      return "Has uncommitted changes. Reviewer keeps it until they are dealt with.";
    case "commits":
      return "Has commits not on any branch. Reviewer keeps it until they are on one.";
    case "none":
      return row.branch === null ? null : `Switched to the branch ${row.branch}.`;
  }
}

function WorktreeRow({
  row,
  removing,
  disabled,
  failure,
  confirming,
  onAsk,
  onConfirm,
  onKeep,
}: {
  row: PullRequestWorktree;
  removing: boolean;
  disabled: boolean;
  failure: string | null;
  confirming: boolean;
  onAsk: () => void;
  onConfirm: () => void;
  onKeep: () => void;
}): ReactElement {
  const state = worktreeState(row);
  const removable = row.checkout !== null && row.changes === "none" && row.locked === null;
  return (
    <li className="flex flex-col gap-1 py-2">
      <div className="flex items-center gap-3">
        <div className="min-w-0 flex-1">
          <p className="text-sm text-foreground">{pullRequestLabel(row.pullRequest)}</p>
          <p className="truncate text-xs text-text-muted" title={row.path}>
            {shortPath(row.path, PATH_MAX)}
          </p>
          {state !== null && <p className="text-xs text-text-faint">{state}</p>}
        </div>
        <OpenNamedPullRequestButton pr={row.pullRequest} />
        {removable && !confirming && (
          <Button
            variant="ghost"
            size="xs"
            className="shrink-0 text-text-muted hover:text-destructive"
            disabled={disabled}
            onClick={onAsk}
          >
            {removing && <Spinner />}
            Remove
          </Button>
        )}
      </div>
      {removable && confirming && (
        <div className="flex flex-wrap items-center gap-2 rounded-md bg-destructive/5 px-2 py-1.5">
          <p className="min-w-0 flex-1 text-xs text-foreground">
            Delete this worktree&apos;s folder? Its ignored files go with it, such as build output
            or an installed node_modules. The pull request&apos;s commits stay in your repository.
          </p>
          <Button variant="destructive" size="xs" onClick={onConfirm}>
            Remove
          </Button>
          <Button variant="ghost" size="xs" onClick={onKeep}>
            Keep
          </Button>
        </div>
      )}
      {failure !== null && <Problem>{failure}</Problem>}
    </li>
  );
}
