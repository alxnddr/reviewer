import type { CommitSha } from "../../../shared/git";
import {
  PULL_REQUEST_BODY_MAX,
  type GitHubChecks,
  type GitHubComparison,
  type GitHubPullRequestActivity,
  type GitHubReviewThread,
} from "../../../shared/github-ipc";
import type { GitHubStatus } from "../../../shared/github-posting";

// The overview scenes for what is happening on a pull request (`PullRequestActivity.tsx`), as data
// `preview.ts` seeds: who the reader is signed in as, what GitHub answered, the commit the review
// read, the pull request's description, whether its fold is open, and — for the scene with
// everything at once — drafts pending on GitHub and a head that moved past the reviewed commit.
// Dev-only, like the harness.
//
// Closes are in the answers because GitHub sends them; the overview draws none of them.

/** GitHub's head of the preview pull request (`preview.ts`'s `previewInfo`), and the commit the
 * review read — the same one, unless a scene says the pull request moved. */
export const ACTIVITY_HEAD: CommitSha = "4f1c2a9b7d3e5f60718293a4b5c6d7e8f9012345";

/** An earlier commit of the preview pull request: the one a review read before the head moved. */
export const ACTIVITY_REVIEWED_EARLIER: CommitSha = "9e2d41c07a5b3f68d1e0c2b4a6f8e1d3c5b7a902";

/** One scene: the reader's status, the activity GitHub answered, the review's reviewed commit,
 * the description, and whether the reader left it open. */
export type ActivityScene = {
  status: GitHubStatus;
  /** GitHub's answer; `loading` while it is on its way; null when it was not asked. */
  activity: GitHubPullRequestActivity | "loading" | null;
  reviewedHead: CommitSha;
  body: string;
  descriptionOpen: boolean;
  /** Drafts the reader left pending on GitHub; none when absent. */
  pending?: number;
  /** GitHub's compare of `reviewedHead` with the head, when the pull request moved past it. The
   * session then reads the pull request's worktree, still at `reviewedHead`. */
  moved?: GitHubComparison;
  /** The agent's title, when the scene needs it to be GitHub's (`ACTIVITY_TITLE`), so the name
   * line leaves GitHub's out; the fixture review's own title otherwise. */
  title?: string;
};

/** GitHub's title of the preview pull request (`preview.ts`'s `previewInfo`). */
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

/** A description written in GitHub's editor: a pasted screenshot's `<img>`, a template's
 * comment, logs folded into nested `<details>`, a `<br>`, a `<script>` that must show nothing, and
 * a tag inside a code span that must stay as written (`lib/description-html.ts`). */
const HTML_BODY = [
  "<!-- Describe the change. -->",
  "Retries now back off, and the dialog says when the next attempt is.<br>Fixes #470.",
  "",
  '<img width="800" alt="The upload dialog with the retry countdown" src="https://github.com/user-attachments/assets/7d1c2b9e" />',
  "",
  "<details>",
  "<summary>Logs from the failing run</summary>",
  "",
  "```",
  "upload 3/5 failed: 503, next in 4s",
  "```",
  "",
  "<details><summary>Earlier attempts</summary>",
  "",
  "Two runs failed the same way before the fix.",
  "",
  "</details>",
  "</details>",
  "",
  "<script>alert('never shown')</script>",
  "",
  "The banner is drawn with `<img src=…>` in the old template, which this removes.",
].join("\n");

/** What the moved scenes (`preview.ts`'s `overview-pr-moved-*`) show under the moved callout: the
 * checks passing on the newest commit and the reader still asked, so the callout is read
 * beside the checks item, whose tooltip names the newest commit. */
export function movedSceneActivity(): GitHubPullRequestActivity {
  return everything({
    reviews: [],
    requested: [{ kind: "user", name: "sam" }],
    threads: [],
    threadCount: 0,
    closes: [],
  });
}

/** The scenes, by preview state name. */
export const ACTIVITY_SCENES: Readonly<Record<string, ActivityScene>> = {
  "overview-pr-activity-passing": {
    // The agent's title is GitHub's, so the name line draws the name alone.
    status: AS_GH,
    activity: everything(),
    reviewedHead: ACTIVITY_HEAD,
    body: SHORT_BODY,
    descriptionOpen: false,
    title: ACTIVITY_TITLE,
  },
  "overview-pr-activity-stack": {
    // The middle layer of a stack of three, the bottom one merged.
    status: AS_GH,
    activity: everything({
      stack: {
        size: 3,
        trunk: "main",
        position: 2,
        layers: [
          { position: 1, number: 481, title: "Add the session store's schema", state: "merged" },
          { position: 2, number: 482, title: "Read sessions through the new store", state: "open" },
          { position: 3, number: 483, title: "Drop the legacy session cache", state: "open" },
        ],
      },
    }),
    reviewedHead: ACTIVITY_HEAD,
    body: SHORT_BODY,
    descriptionOpen: false,
    title: ACTIVITY_TITLE,
  },
  "overview-pr-activity-stack-long": {
    // Layer 12 of a stack of 21 (this review's #482 among them), the bottom four merged.
    status: AS_GH,
    activity: everything({
      stack: {
        size: 21,
        trunk: "main",
        position: 12,
        layers: Array.from({ length: 21 }, (_, index) => ({
          position: index + 1,
          number: 471 + index,
          title: `Layer ${index + 1} of the session store`,
          state: index < 4 ? ("merged" as const) : ("open" as const),
        })),
      },
    }),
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
        {
          login: "kim",
          bot: false,
          state: "changesRequested",
          at: "2026-12-06T11:40:00Z",
          avatar: "https://avatars.githubusercontent.com/u/583231?s=48",
        },
        {
          login: "lee",
          bot: false,
          state: "approved",
          at: "2026-12-06T10:15:00Z",
          avatar: "https://avatars.githubusercontent.com/u/9919?s=48",
        },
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
  "overview-pr-activity-html": {
    status: AS_GH,
    activity: everything(),
    reviewedHead: ACTIVITY_HEAD,
    body: HTML_BODY,
    descriptionOpen: true,
  },
  "overview-pr-activity-withheld": {
    status: AS_GH,
    activity: everything({ checks: null }),
    reviewedHead: ACTIVITY_HEAD,
    body: SHORT_BODY,
    descriptionOpen: false,
  },
  "overview-pr-activity-loading": {
    // Asked, the answer on its way: the rows it will fill are held open and empty.
    status: AS_GH,
    activity: "loading",
    reviewedHead: ACTIVITY_HEAD,
    body: SHORT_BODY,
    descriptionOpen: false,
  },
  "overview-pr-activity-everything": {
    // Every line at once: the head moved three commits past the review, two drafts wait on
    // GitHub, checks fail on the newest commit, kim asked for changes, an open conversation was
    // written at the reviewed commit over lines this review comments on, and a description.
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
    // What the store would hold had it been asked: the overview still draws none of it.
    status: ANONYMOUS,
    activity: everything(),
    reviewedHead: ACTIVITY_HEAD,
    body: SHORT_BODY,
    descriptionOpen: false,
  },
};
