import { pullRequestLabel, type PullRequest } from "../../../shared/pull-request";

// Whether the reader left a pull request's description open (`components/PullRequestActivity.tsx`),
// for the rest of the launch, per pull request — held here rather than in the component, because
// the overview unmounts every time the reader leaves it, and a fold that closed behind them would
// move everything under it: the document's return position is in pixels
// (`OverviewScreen.tsx`'s `useDocPosition`). Not persisted, and not a store: nothing else reads
// it, and a new launch starts folded, as the description is meant to.

const open = new Set<string>();

function key(pr: PullRequest): string {
  return pullRequestLabel(pr).toLowerCase();
}

export function isDescriptionOpen(pr: PullRequest): boolean {
  return open.has(key(pr));
}

export function setDescriptionOpen(pr: PullRequest, value: boolean): void {
  if (value) {
    open.add(key(pr));
  } else {
    open.delete(key(pr));
  }
}
