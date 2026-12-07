import type { GitHubPullRequestInfo } from "../../../shared/github-ipc";
import type { PullRequest } from "../../../shared/pull-request";
import type { Loadable } from "../stores/pull-request-facts";
import type { GitHubReader } from "./github-connection";
import { GITHUB_SETTINGS_PLACE, githubUncheckedReason } from "./github-failure-message";

// What the overview's pull request block draws from GitHub's answer about the pull request
// (`components/PullRequestIdentity.tsx`), decided here so every state has a test:
//
//   - nothing yet — not asked, or on its way: the name alone, the facts line's row held empty so
//     the title does not jump when the answer lands. No skeleton, no "Loading…".
//   - loaded: the facts line under the name, and GitHub's title after the name when it differs
//     from the agent's.
//   - hidden: GitHub answered `notFound`, which is what a private repository looks like to
//     whoever asked. The line under the name says so, naming who asked — Reviewer without a
//     sign-in, the reader's `gh`, or their token — and what would let it see.
//   - unchecked: any other failure (a spent limit, no network). Nothing is drawn under the name;
//     the name's tooltip says GitHub was not asked just now, and why.

export type IdentityFacts =
  | { kind: "nothing" }
  | { kind: "loaded"; info: GitHubPullRequestInfo }
  | { kind: "hidden"; sentence: string }
  | { kind: "unchecked"; hint: string };

/** Why GitHub showed nothing, said about whoever asked. A sentence that names
 * `GITHUB_SETTINGS_PLACE` is drawn with it as a link. */
function hiddenSentence(reader: GitHubReader, pr: PullRequest): string {
  switch (reader.kind) {
    case "anonymous":
      return `GitHub didn't show this pull request to Reviewer. Sign in with gh or add a token in ${GITHUB_SETTINGS_PLACE} to see private ones.`;
    case "gh":
      return `GitHub didn't show this pull request to ${reader.login}. gh may not have access to ${pr.owner}'s private repositories.`;
    case "token":
      return `GitHub didn't show this pull request to your token, which may not cover this repository. See ${GITHUB_SETTINGS_PLACE}.`;
  }
}

export function identityFacts(
  info: Loadable<GitHubPullRequestInfo> | null,
  reader: GitHubReader,
  pr: PullRequest,
): IdentityFacts {
  if (info === null) {
    return { kind: "nothing" };
  }
  switch (info.phase) {
    case "idle":
    case "loading":
      return { kind: "nothing" };
    case "loaded":
      return { kind: "loaded", info: info.value };
    case "failed":
      return info.failure.code === "notFound"
        ? { kind: "hidden", sentence: hiddenSentence(reader, pr) }
        : {
            kind: "unchecked",
            hint: `Not checked with GitHub just now: ${githubUncheckedReason(info.failure, reader)}.`,
          };
  }
}
