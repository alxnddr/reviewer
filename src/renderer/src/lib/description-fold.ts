import { pullRequestKey, type PullRequest } from "../../../shared/pull-request";

const open = new Set<string>();

export function isDescriptionOpen(pr: PullRequest): boolean {
  return open.has(pullRequestKey(pr));
}

export function setDescriptionOpen(pr: PullRequest, value: boolean): void {
  if (value) {
    open.add(pullRequestKey(pr));
  } else {
    open.delete(pullRequestKey(pr));
  }
}
