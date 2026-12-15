import type { GitHubPullRequestInfo } from "../../../shared/github-ipc";
import type { PullRequest } from "../../../shared/pull-request";
import type { Loadable } from "../stores/pull-request-facts";
import type { GitHubReader } from "./github-connection";
import { GITHUB_SETTINGS_PLACE, githubUncheckedReason } from "./github-failure-message";

export type IdentityFacts =
  | { kind: "nothing" }
  | { kind: "loaded"; info: GitHubPullRequestInfo }
  | { kind: "hidden"; sentence: string }
  | { kind: "unchecked"; hint: string };

function hiddenSentence(reader: GitHubReader, pr: PullRequest): string {
  switch (reader.kind) {
    case "nobody":
      return `GitHub didn't show this pull request to Reviewer. Connect gh in ${GITHUB_SETTINGS_PLACE} to see private ones.`;
    case "gh":
      return `GitHub didn't show this pull request to ${reader.login}. gh may not have access to ${pr.owner}'s private repositories.`;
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
            hint: `Not checked with GitHub just now: ${githubUncheckedReason(info.failure)}.`,
          };
  }
}
