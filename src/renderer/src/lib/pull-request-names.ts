import type { GitHubPullRequestInfo } from "../../../shared/github-ipc";
import { countLabel } from "../../../shared/plural";
import { pullRequestLabel, type PullRequest } from "../../../shared/pull-request";
import { shortRef } from "./refs";
import { shortAge } from "./relative-time";

export function pullRequestNumber(pr: PullRequest): string {
  return `#${pr.number}`;
}

export function pullRequestName(pr: PullRequest): string {
  switch (pr.host) {
    case "github.com":
      return `${pr.owner}/${pr.repo} ${pullRequestNumber(pr)}`;
  }
}

export function reviewRangeLabel(
  pr: PullRequest | null,
  base: string,
  head: string,
  info: GitHubPullRequestInfo | null,
): readonly string[] {
  if (pr === null) {
    return [`${shortRef(base)} → ${shortRef(head)}`];
  }
  const branches = info === null ? null : branchPair(info);
  return branches === null ? [pullRequestNumber(pr)] : [pullRequestNumber(pr), branches.shown];
}

function headName(info: GitHubPullRequestInfo): string | null {
  if (info.headRef === null) {
    return null;
  }
  return info.headOwner === null ? info.headRef : `${info.headOwner}:${info.headRef}`;
}

export type BranchSpelling = { shown: string; full: string };

function branchPair(info: GitHubPullRequestInfo): BranchSpelling | null {
  const head = headName(info);
  if (head === null || info.base === null) {
    return null;
  }
  const full = `${head} → ${info.base}`;
  return { shown: info.baseIsDefault ? head : full, full };
}

function since(word: string, at: string | null, now: Date): string {
  if (at === null) {
    return word;
  }
  const age = shortAge(at, now);
  if (age === "") {
    return word;
  }
  return age === "now" ? `${word} just now` : `${word} ${age} ago`;
}

export function pullRequestStateWords(info: GitHubPullRequestInfo, now: Date): string {
  switch (info.state) {
    case "open":
      return info.draft ? "Draft" : "Open";
    case "closed":
      return since("Closed", info.closedAt, now);
    case "merged":
      return since("Merged", info.mergedAt, now);
  }
}

export function pullRequestBranches(info: GitHubPullRequestInfo): BranchSpelling | null {
  const pair = branchPair(info);
  if (pair !== null) {
    return pair;
  }
  const head = headName(info);
  const half = head === null ? (info.base === null ? null : `into ${info.base}`) : `from ${head}`;
  return half === null ? null : { shown: half, full: half };
}

export function pullRequestFacts(info: GitHubPullRequestInfo, now: Date): readonly string[] {
  return [
    pullRequestStateWords(info, now),
    info.author,
    pullRequestBranches(info)?.shown ?? null,
  ].filter((part): part is string => part !== null);
}

export function githubTitleShown(githubTitle: string, agentTitle: string): boolean {
  const fold = (title: string): string => title.trim().toLocaleLowerCase();
  return fold(githubTitle) !== "" && fold(githubTitle) !== fold(agentTitle);
}

export function openPullRequestHint(pr: PullRequest): string {
  return `Open ${pullRequestLabel(pr)} on GitHub`;
}

export function pendingDraftsSentence(count: number, checked: boolean): string {
  const drafts = countLabel(count, "draft");
  return checked
    ? `${drafts} pending on GitHub, visible only to you.`
    : `${drafts} pending on GitHub, as last checked.`;
}

export function pendingDraftsBadge(count: number): string {
  return `${count} pending`;
}
