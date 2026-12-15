import type {
  GitHubPullRequestActivity,
  GitHubPullRequestInfo,
} from "../../../../shared/github-ipc";
import type { GitHubStatus } from "../../../../shared/github-posting";

export function pullRequestInfo(
  overrides: Partial<GitHubPullRequestInfo> = {},
): GitHubPullRequestInfo {
  return {
    title: "Retry flaky uploads",
    state: "open",
    draft: false,
    base: "main",
    baseIsDefault: true,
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

export function connectedAs(login = "octocat"): GitHubStatus {
  return { kind: "connected", login };
}

export const NOT_INSTALLED: GitHubStatus = { kind: "notInstalled" };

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
