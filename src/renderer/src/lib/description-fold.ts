import { pullRequestLabel, type PullRequest } from "../../../shared/pull-request";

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
