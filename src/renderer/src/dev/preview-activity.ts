import type { CommitSha } from "../../../shared/git";
import {
  type GitHubChecks,
  type GitHubComparison,
  type GitHubPullRequestActivity,
  type GitHubReviewThread,
} from "../../../shared/github-ipc";
import type { GitHubStatus } from "../../../shared/github-posting";

export const ACTIVITY_HEAD: CommitSha = "4f1c2a9b7d3e5f60718293a4b5c6d7e8f9012345";

export const ACTIVITY_REVIEWED_EARLIER: CommitSha = "9e2d41c07a5b3f68d1e0c2b4a6f8e1d3c5b7a902";

export type ActivityScene = {
  status: GitHubStatus;
  activity: GitHubPullRequestActivity | "loading" | null;
  reviewedHead: CommitSha;
  body: string;
  descriptionOpen: boolean;
  pending?: number;
  moved?: GitHubComparison;
  title?: string;
};

export const ACTIVITY_TITLE = "Retry flaky uploads with exponential backoff";

const AS_GH: GitHubStatus = { kind: "connected", login: "sam" };
const ANONYMOUS: GitHubStatus = { kind: "notInstalled" };

const RUN = (id: number): string => `https://github.com/acme/widget/runs/${id}`;

const PASSING: GitHubChecks = {
  state: "passing",
  counts: { passing: 11, failing: 0, running: 0, skipped: 1 },
  checks: [
    { name: "build", outcome: "passing", url: RUN(1) },
    { name: "lint", outcome: "passing", url: RUN(2) },
    { name: "unit (node 22)", outcome: "passing", url: RUN(3) },
  ],
};

const FAILING: GitHubChecks = {
  state: "failing",
  counts: { passing: 9, failing: 4, running: 0, skipped: 1 },
  checks: [
    { name: "build", outcome: "passing", url: RUN(1) },
    { name: "e2e (linux, chromium)", outcome: "failing", url: RUN(4) },
    { name: "e2e (macos, webkit)", outcome: "failing", url: RUN(5) },
    { name: "ci/coverage", outcome: "failing", url: null },
    { name: "integration", outcome: "failing", url: RUN(6) },
  ],
};

function thread(overrides: Partial<GitHubReviewThread> = {}): GitHubReviewThread {
  return {
    path: "greet.ts",
    side: "RIGHT",
    resolved: true,
    outdated: false,
    lines: { start: 5, end: 5 },
    original: { commit: ACTIVITY_HEAD, lines: { start: 5, end: 5 } },
    author: "lee",
    bot: false,
    url: "https://github.com/acme/widget/pull/482#discussion_r1001",
    ...overrides,
  };
}

function everything(overrides: Partial<GitHubPullRequestActivity> = {}): GitHubPullRequestActivity {
  return {
    head: ACTIVITY_HEAD,
    checks: PASSING,
    reviews: [
      {
        login: "lee",
        bot: false,
        state: "approved",
        at: "2026-12-06T10:15:00Z",
        avatar: "https://avatars.githubusercontent.com/u/9919?s=48",
      },
      { login: "coderabbitai", bot: true, state: "commented", at: "2026-12-06T09:02:00Z" },
    ],
    requested: [{ kind: "user", name: "sam" }],
    threads: [thread(), thread({ path: "added.txt", lines: { start: 1, end: 1 } })],
    threadCount: 2,
    closes: [
      {
        number: 470,
        title: "Uploads fail on a flaky network",
        url: "https://github.com/acme/widget/issues/470",
        repository: null,
      },
      {
        number: 12,
        title: "Write the retry guide",
        url: "https://github.com/acme/handbook/issues/12",
        repository: { owner: "acme", repo: "handbook" },
      },
    ],
    ...overrides,
  };
}

const SHORT_BODY = [
  "<!-- Thanks for the pull request! Describe what it changes and why. -->",
  "## What",
  "",
  "Uploads that fail on a flaky network are retried with exponential backoff, up to five times, instead of failing the whole batch. Fixes #470.",
  "",
  "## Why",
  "",
  "See the retry guide in acme/handbook#12. The old loop retried at once and hammered the upstream.",
].join("\n");

export function movedSceneActivity(): GitHubPullRequestActivity {
  return everything({
    reviews: [],
    requested: [{ kind: "user", name: "sam" }],
    threads: [],
    threadCount: 0,
    closes: [],
  });
}

export const ACTIVITY_SCENES: Readonly<Record<string, ActivityScene>> = {
  "overview-pr-activity-passing": {
    status: AS_GH,
    activity: everything(),
    reviewedHead: ACTIVITY_HEAD,
    body: SHORT_BODY,
    descriptionOpen: false,
    title: ACTIVITY_TITLE,
  },
  "overview-pr-activity-failing": {
    status: AS_GH,
    activity: everything({ checks: FAILING }),
    reviewedHead: ACTIVITY_HEAD,
    body: SHORT_BODY,
    descriptionOpen: false,
  },
  "overview-pr-activity-everything": {
    status: AS_GH,
    activity: everything({
      checks: FAILING,
      reviews: [
        {
          login: "lee",
          bot: false,
          state: "approved",
          at: "2026-12-06T10:15:00Z",
          avatar: "https://avatars.githubusercontent.com/u/9919?s=48",
        },
        { login: "kim", bot: false, state: "changesRequested", at: "2026-12-06T11:40:00Z" },
      ],
      requested: [{ kind: "team", name: "platform" }],
      threads: [
        thread({
          resolved: false,
          lines: { start: 7, end: 7 },
          original: { commit: ACTIVITY_REVIEWED_EARLIER, lines: { start: 5, end: 5 } },
          author: "kim",
        }),
        thread({ path: "added.txt", lines: { start: 1, end: 1 } }),
      ],
      threadCount: 2,
    }),
    reviewedHead: ACTIVITY_REVIEWED_EARLIER,
    body: SHORT_BODY,
    descriptionOpen: false,
    pending: 2,
    moved: { status: "ahead", aheadBy: 3, behindBy: 0 },
  },
  "overview-pr-activity-anonymous": {
    status: ANONYMOUS,
    activity: everything(),
    reviewedHead: ACTIVITY_HEAD,
    body: SHORT_BODY,
    descriptionOpen: false,
  },
};
