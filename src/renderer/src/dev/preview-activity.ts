import type { CommitSha } from "../../../shared/git";
import {
  PULL_REQUEST_BODY_MAX,
  type GitHubChecks,
  type GitHubPullRequestActivity,
  type GitHubReviewThread,
} from "../../../shared/github-ipc";
import type { GitHubStatus } from "../../../shared/github-posting";

// The overview scenes for what is happening on a pull request (`PullRequestActivity.tsx`), as data
// `preview.ts` seeds: who the reader is signed in as, what GitHub answered, the commit the review
// read, the pull request's description, and whether its fold is open. Dev-only, like the harness.

/** GitHub's head of the preview pull request (`preview.ts`'s `previewInfo`), and the commit the
 * review read — the same one, unless a scene says the pull request moved. */
export const ACTIVITY_HEAD: CommitSha = "4f1c2a9b7d3e5f60718293a4b5c6d7e8f9012345";

/** One scene: the reader's status, the activity GitHub answered (null: not asked), the review's
 * reviewed commit, the description, and whether the reader left it open. */
export type ActivityScene = {
  status: GitHubStatus;
  activity: GitHubPullRequestActivity | null;
  reviewedHead: CommitSha;
  body: string;
  descriptionOpen: boolean;
};

const AS_GH: GitHubStatus = { tokens: [], gh: { kind: "ready", login: "sam" }, exposedBy: [] };
const AS_TOKEN: GitHubStatus = {
  tokens: [{ kind: "fineGrained", login: "sam", owner: "acme", expiresAt: null }],
  gh: { kind: "missing" },
  exposedBy: [],
};
const ANONYMOUS: GitHubStatus = { tokens: [], gh: { kind: "missing" }, exposedBy: [] };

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

const RUNNING: GitHubChecks = {
  state: "running",
  counts: { passing: 7, failing: 0, running: 5, skipped: 0 },
  checks: [
    { name: "build", outcome: "passing", url: RUN(1) },
    { name: "e2e (linux, chromium)", outcome: "running", url: RUN(4) },
  ],
};

/** A thread `lee` started on the reviewed commit, unresolved, over `greet.ts` lines the fixture
 * review also comments on (its first comment covers 4–6 on the new side). */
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

/** Everything present: checks passing, an approval, a comment from an app, nobody else asked, two
 * conversations both resolved, one issue closed here and one elsewhere. */
function everything(overrides: Partial<GitHubPullRequestActivity> = {}): GitHubPullRequestActivity {
  return {
    head: ACTIVITY_HEAD,
    checks: PASSING,
    reviews: [
      { login: "lee", bot: false, state: "approved", at: "2026-12-06T10:15:00Z" },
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

/** A description past the wire's bound, cut where main cuts it: a template, prose, a list, code,
 * a screenshot and a checklist, over and over. */
function longBody(): string {
  const section = [
    "<!-- Describe your change. Screenshots help. -->",
    "## Summary",
    "",
    "This replaces the upload loop's immediate retry with exponential backoff and jitter. The worker now keeps a batch it could not send and tries again at 1 s, 2 s, 4 s, 8 s and 16 s before it gives up and reports the batch as failed, so a network that drops for a few seconds no longer costs the whole batch. Follows #455 and the design in acme/handbook#12.",
    "",
    "### Changes",
    "",
    "- `uploadBatch` takes a `RetryPolicy` instead of a retry count.",
    "- The acknowledgement is checked before a retry, so a batch the upstream already took is never sent twice.",
    "- Metrics: `upload_retry_total` by attempt.",
    "",
    "```ts",
    "const policy = backoff({ base: 1000, factor: 2, attempts: 5, jitter: 0.2 });",
    "await uploadBatch(batch, policy);",
    "```",
    "",
    "![upload dashboard after the change](https://user-images.githubusercontent.com/1/dashboard.png)",
    "",
    "- [x] Tests added",
    "- [ ] Docs updated",
    "",
  ].join("\n");
  return section
    .repeat(Math.ceil(PULL_REQUEST_BODY_MAX / section.length))
    .slice(0, PULL_REQUEST_BODY_MAX);
}

/** The scenes, by preview state name. */
export const ACTIVITY_SCENES: Readonly<Record<string, ActivityScene>> = {
  "overview-pr-activity-passing": {
    status: AS_GH,
    activity: everything(),
    reviewedHead: ACTIVITY_HEAD,
    body: SHORT_BODY,
    descriptionOpen: false,
  },
  "overview-pr-activity-failing": {
    status: AS_GH,
    activity: everything({ checks: FAILING }),
    reviewedHead: ACTIVITY_HEAD,
    body: SHORT_BODY,
    descriptionOpen: false,
  },
  "overview-pr-activity-running": {
    status: AS_GH,
    activity: everything({
      checks: RUNNING,
      reviews: [],
      requested: [{ kind: "user", name: "sam" }],
    }),
    reviewedHead: ACTIVITY_HEAD,
    body: SHORT_BODY,
    descriptionOpen: false,
  },
  "overview-pr-activity-changes": {
    status: AS_GH,
    activity: everything({
      reviews: [
        { login: "kim", bot: false, state: "changesRequested", at: "2026-12-06T11:40:00Z" },
        { login: "lee", bot: false, state: "approved", at: "2026-12-06T10:15:00Z" },
        { login: "coderabbitai", bot: true, state: "commented", at: "2026-12-06T09:02:00Z" },
      ],
      requested: [
        { kind: "user", name: "sam" },
        { kind: "team", name: "platform" },
      ],
      threads: [
        thread({ resolved: false, path: "added.txt", lines: { start: 1, end: 1 } }),
        thread(),
      ],
      threadCount: 2,
    }),
    reviewedHead: ACTIVITY_HEAD,
    body: SHORT_BODY,
    descriptionOpen: false,
  },
  "overview-pr-activity-no-reviewers": {
    status: AS_GH,
    activity: everything({ reviews: [], requested: [], threads: [], threadCount: 0, closes: [] }),
    reviewedHead: ACTIVITY_HEAD,
    body: "",
    descriptionOpen: false,
  },
  "overview-pr-activity-threads": {
    status: AS_GH,
    activity: everything({
      // A hundred of 140 named; twelve open, two of them over lines this review comments on —
      // one written at the reviewed commit, one numbered against it because GitHub's head is it.
      threads: Array.from({ length: 100 }, (_, index) =>
        thread({
          path: index < 2 ? "greet.ts" : `src/module-${index}.ts`,
          resolved: index >= 12,
          lines: index === 1 ? { start: 80, end: 81 } : { start: 5, end: 5 },
          original: index === 1 ? null : { commit: ACTIVITY_HEAD, lines: { start: 5, end: 5 } },
          author: index === 1 ? "coderabbitai" : "lee",
          bot: index === 1,
          url: `https://github.com/acme/widget/pull/482#discussion_r${1000 + index}`,
        }),
      ),
      threadCount: 140,
    }),
    reviewedHead: ACTIVITY_HEAD,
    body: SHORT_BODY,
    descriptionOpen: false,
  },
  "overview-pr-activity-description": {
    status: AS_GH,
    activity: everything(),
    reviewedHead: ACTIVITY_HEAD,
    body: longBody(),
    descriptionOpen: true,
  },
  "overview-pr-activity-withheld": {
    status: AS_TOKEN,
    activity: everything({ checks: null }),
    reviewedHead: ACTIVITY_HEAD,
    body: SHORT_BODY,
    descriptionOpen: false,
  },
  "overview-pr-activity-anonymous": {
    // What the store would hold had it been asked: the overview still draws none of it.
    status: ANONYMOUS,
    activity: everything(),
    reviewedHead: ACTIVITY_HEAD,
    body: SHORT_BODY,
    descriptionOpen: false,
  },
};
