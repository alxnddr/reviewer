import type { GitHubPullRequestInfo } from "../../../shared/github-ipc";
import { countLabel } from "../../../shared/plural";
import { pullRequestLabel, type PullRequest } from "../../../shared/pull-request";
import { shortRef } from "./refs";
import { shortAge } from "./relative-time";

// How the window names the pull request a review is of, wherever it names it: the overview's
// pull request block, the rail's top bar, a tab, a recents row, a tooltip. Pure strings, so each
// rule has a test and no two surfaces spell the same pull request two ways.
//
// Two spellings, and the split is deliberate. Where the name is read as a heading — the
// overview, a recents row — it is `acme/widget #482`, the repository and the number apart, the
// way GitHub's own page sets them. Where it is a token inside a sentence — a tooltip, a hint —
// it is `acme/widget#482` (`pullRequestLabel`), the spelling a reader pastes into GitHub's
// search and the one the CLI prints. Where room is short (a tab, the rail's bar) it is the
// number alone, `#482`: the tab strip and the rail are inside one review, whose repository the
// reader already knows.
//
// What GitHub says about the pull request (`GitHubPullRequestInfo`) is said in GitHub's own words:
// `Open`, `Draft`, `Merged 3d ago`, `Closed 2h ago`. The branches are one spelling wherever the
// window names them (`pullRequestBranches`): the head alone, `ws-queue`, when it goes into the
// repository's default branch, which nearly every pull request does and which a real branch name
// leaves no room to repeat; else the head first and an arrow into the base, `ws-queue → release`.
// The full pair is always the spelling's `full`, for a tooltip. A fork's head carries its owner,
// `sam:ws-queue`, because there the branch name alone points at the wrong repository. A
// range of commits runs the other way, base to head, so where a pull request is named the range is
// not (`reviewRangeLabel`).

/** `#482` — the number alone. */
export function pullRequestNumber(pr: PullRequest): string {
  return `#${pr.number}`;
}

/** `acme/widget #482` — the name a heading or a row reads. */
export function pullRequestName(pr: PullRequest): string {
  switch (pr.host) {
    case "github.com":
      return `${pr.owner}/${pr.repo} ${pullRequestNumber(pr)}`;
  }
}

/** The rail's top bar for a review. A review of no pull request reads its range, base to head,
 * `origin/main → 3f2a9c1`. A review of a pull request reads its number, then its branches once
 * GitHub has named both, `#482 · ws-queue`, and the number alone until then, or when GitHub
 * never does (anonymous, unreachable, one side unnamed). Never the range there: the branches run
 * head into base, the range base to head, and the bar used to show the one and then flip to the
 * other, so one arrow meant two directions in one place. A Review Pull Request… worktree's range
 * is two shas anyway; the commits themselves are listed when the bar is opened. */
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

/** The head branch as GitHub's page names it: `ws-queue`, or `sam:ws-queue` from a fork. */
function headName(info: GitHubPullRequestInfo): string | null {
  if (info.headRef === null) {
    return null;
  }
  return info.headOwner === null ? info.headRef : `${info.headOwner}:${info.headRef}`;
}

/** How a pull request's branches are drawn: `shown` on the line, `full` the pair, for a tooltip. */
export type BranchSpelling = { shown: string; full: string };

/** Both branches, the head alone when the base is the default branch; null unless GitHub named
 * both. */
function branchPair(info: GitHubPullRequestInfo): BranchSpelling | null {
  const head = headName(info);
  if (head === null || info.base === null) {
    return null;
  }
  const full = `${head} → ${info.base}`;
  return { shown: info.baseIsDefault ? head : full, full };
}

/** `Merged 3d ago`, or `Merged just now` inside the first minute. */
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

/** The pull request's state in GitHub's words. A closed or merged one says how long ago. */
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

/** `ws-queue`, `sam:ws-queue`, `ws-queue → release`; the half GitHub named in words (`into main`,
 * `from ws-queue`), because an arrow with one end says nothing; or null. */
export function pullRequestBranches(info: GitHubPullRequestInfo): BranchSpelling | null {
  const pair = branchPair(info);
  if (pair !== null) {
    return pair;
  }
  const head = headName(info);
  const half = head === null ? (info.base === null ? null : `into ${info.base}`) : `from ${head}`;
  return half === null ? null : { shown: half, full: half };
}

/** The facts line under the pull request's name: state, author, branches — `Open`, `sam`,
 * `ws-queue`. A part GitHub did not give is left out, never guessed. */
export function pullRequestFacts(info: GitHubPullRequestInfo, now: Date): readonly string[] {
  return [
    pullRequestStateWords(info, now),
    info.author,
    pullRequestBranches(info)?.shown ?? null,
  ].filter((part): part is string => part !== null);
}

/** Whether the name line shows GitHub's title after the name: only when it says something the
 * agent's title under the block does not. Compared trimmed and case-folded, because an agent that
 * copied the title often changed only its case, and the same words twice 100px apart read as a
 * mistake. */
export function githubTitleShown(githubTitle: string, agentTitle: string): boolean {
  const fold = (title: string): string => title.trim().toLocaleLowerCase();
  return fold(githubTitle) !== "" && fold(githubTitle) !== fold(agentTitle);
}

/** The tooltip on every control that opens the pull request itself. */
export function openPullRequestHint(pr: PullRequest): string {
  return `Open ${pullRequestLabel(pr)} on GitHub`;
}

/** The overview's line about drafts the reader left on GitHub: they are invisible to the author
 * until the reader submits them there, which is the whole reason it is said at all. `checked`
 * false is a count from the record that GitHub could not confirm just now, and the sentence
 * says so rather than vouching for it. */
export function pendingDraftsSentence(count: number, checked: boolean): string {
  const drafts = countLabel(count, "draft");
  return checked
    ? `${drafts} pending on GitHub, visible only to you.`
    : `${drafts} pending on GitHub, as last checked.`;
}

/** The recents row's badge for the same drafts. */
export function pendingDraftsBadge(count: number): string {
  return `${count} pending`;
}
