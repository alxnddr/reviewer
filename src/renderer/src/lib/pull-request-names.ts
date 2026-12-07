import type { GitHubPullRequestInfo } from "../../../shared/github-ipc";
import { countLabel } from "../../../shared/plural";
import { pullRequestLabel, type PullRequest } from "../../../shared/pull-request";
import { shortRef } from "./refs";
import { shortAge } from "./relative-time";

// How the window names the pull request a review is of, wherever it names it: the overview's
// identity block, the rail's top bar, a tab, a recents row, a tooltip. Pure strings, so each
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
// `Open`, `Draft`, `Merged 3d ago`, `Closed 2h ago`; the branches as its page puts them, `into
// main from ws-queue`, and a fork's head with its owner, `from sam:ws-queue`, because there the
// branch name alone points at the wrong repository.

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

/** The reviewed range as the rail reads it: `origin/main → 3f2a9c1`. */
export function reviewRange(base: string, head: string): string {
  return `${shortRef(base)} → ${shortRef(head)}`;
}

/** The rail's top bar for a review: led by the pull request's number when there is one, then its
 * branches once GitHub has named both — `#482 · ws-queue into main` — and the reviewed range until
 * then, `#482 · origin/main → 3f2a9c1`. A review's range is two shas for a Review Pull Request…
 * worktree; the branches are what the reader knows the pull request by. */
export function reviewRangeLabel(
  pr: PullRequest | null,
  base: string,
  head: string,
  info: GitHubPullRequestInfo | null,
): string {
  if (pr === null) {
    return reviewRange(base, head);
  }
  const headBranch = info === null ? null : headName(info);
  return info === null || info.base === null || headBranch === null
    ? `${pullRequestNumber(pr)} · ${reviewRange(base, head)}`
    : `${pullRequestNumber(pr)} · ${headBranch} into ${info.base}`;
}

/** The head branch as GitHub's page names it: `ws-queue`, or `sam:ws-queue` from a fork. */
function headName(info: GitHubPullRequestInfo): string | null {
  if (info.headRef === null) {
    return null;
  }
  return info.headOwner === null ? info.headRef : `${info.headOwner}:${info.headRef}`;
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

/** `into main from ws-queue`, `into main from sam:ws-queue` — or the half GitHub named, or null. */
export function pullRequestBranches(info: GitHubPullRequestInfo): string | null {
  const into = info.base === null ? null : `into ${info.base}`;
  const head = headName(info);
  const from = head === null ? null : `from ${head}`;
  if (into === null || from === null) {
    return into ?? from;
  }
  return `${into} ${from}`;
}

/** The identity block's second line: state, author, branches — `Open · sam · into main from
 * ws-queue`. A part GitHub did not give is left out, never guessed. */
export function pullRequestFactsLine(info: GitHubPullRequestInfo, now: Date): string {
  return [pullRequestStateWords(info, now), info.author, pullRequestBranches(info)]
    .filter((part): part is string => part !== null)
    .join(" · ");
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
  const drafts = countLabel(count, "comment");
  return checked
    ? `${drafts} pending on GitHub, visible only to you.`
    : `${drafts} pending on GitHub, as last checked.`;
}

/** The recents row's badge for the same drafts. */
export function pendingDraftsBadge(count: number): string {
  return `${count} pending`;
}
