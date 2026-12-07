import { pullRequestLabel, type PullRequest } from "../../../shared/pull-request";
import { shortRef } from "./refs";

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

/** The rail's top bar for a review: the reviewed range, led by the pull request's number when
 * there is one — `#482 · origin/main → 3f2a9c1`. */
export function reviewRangeLabel(pr: PullRequest | null, base: string, head: string): string {
  const range = `${shortRef(base)} → ${shortRef(head)}`;
  return pr === null ? range : `${pullRequestNumber(pr)} · ${range}`;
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
  const drafts = count === 1 ? "1 comment" : `${count} comments`;
  return checked
    ? `${drafts} pending on GitHub, visible only to you.`
    : `${drafts} pending on GitHub, as last checked.`;
}

/** The recents row's badge for the same drafts. */
export function pendingDraftsBadge(count: number): string {
  return `${count} pending`;
}
