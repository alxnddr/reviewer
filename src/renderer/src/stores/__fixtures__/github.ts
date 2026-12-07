import type { GitHubPullRequestInfo } from "../../../../shared/github-ipc";
import type { GitHubStatus } from "../../../../shared/github-posting";

// GitHub's answers as the renderer receives them, for the store and `lib/` suites that read
// them. One builder per shape, so a field added to the wire is one edit here, and a test names
// only the fields it is about.

/** One pull request as `github:pull-request` answers it: an open one, from a branch of the base
 * repository, by `mira`. */
export function pullRequestInfo(
  overrides: Partial<GitHubPullRequestInfo> = {},
): GitHubPullRequestInfo {
  return {
    title: "Retry flaky uploads",
    state: "open",
    draft: false,
    base: "main",
    head: "a".repeat(40),
    author: "mira",
    headRef: "ws-queue",
    headOwner: null,
    closedAt: null,
    mergedAt: null,
    additions: 12,
    deletions: 3,
    changedFiles: 2,
    body: "",
    ...overrides,
  };
}

/** `github:status` with nothing held, `gh` missing, and a clean run. */
export function githubStatus(overrides: Partial<GitHubStatus> = {}): GitHubStatus {
  return { tokens: [], gh: { kind: "missing" }, exposedBy: [], ...overrides };
}
