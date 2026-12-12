import type {
  GitHubPullRequestActivity,
  GitHubPullRequestInfo,
} from "../../../../shared/github-ipc";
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

/** What `github:pull-request-activity` answers for an open pull request nobody has looked at
 * yet: its checks passing, no reviews, nobody asked, no threads, closing nothing. */
export function pullRequestActivity(
  overrides: Partial<GitHubPullRequestActivity> = {},
): GitHubPullRequestActivity {
  return {
    head: "a".repeat(40),
    checks: {
      state: "passing",
      counts: { passing: 3, failing: 0, running: 0, skipped: 0 },
      checks: [
        { name: "build", outcome: "passing", url: "https://github.com/acme/widget/runs/1" },
        { name: "lint", outcome: "passing", url: "https://github.com/acme/widget/runs/2" },
        { name: "test", outcome: "passing", url: "https://github.com/acme/widget/runs/3" },
      ],
    },
    reviews: [],
    requested: [],
    threads: [],
    threadCount: 0,
    closes: [],
    ...overrides,
  };
}
