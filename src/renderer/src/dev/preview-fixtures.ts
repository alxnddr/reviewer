import type { BranchList, CommitSha, LogEntry } from "../../../shared/git";
import type { RecentReview } from "../../../shared/review-ipc";
import type { Comment, ReviewLayer, ReviewOverview, ReviewVerdict } from "../../../shared/review";
import { useCliStore } from "../stores/cli";
import { promptFor } from "../../../shared/pull-request-prompt";
import { usePullRequestStore } from "../stores/pull-request";
import { SETTINGS_DEFAULTS } from "../../../shared/settings";
import { type PullRequest } from "../../../shared/pull-request";
import type { PullRequestWorktree } from "../../../shared/pull-request-ipc";
import type {
  GitHubPullRequestInfo,
  GitHubQueue,
  GitHubQueueItem,
} from "../../../shared/github-ipc";
import { useReviewQueueStore, type QueueEntry } from "../stores/review-queue";
import { useRecentReviewsStore } from "../stores/recent-reviews";
import { useGitHubStore } from "../stores/github";
import { createSessionSlice, useReviewStore, type SessionSlice } from "../stores/review";
import { ACTIVITY_HEAD, ACTIVITY_TITLE } from "./preview-activity";

export const HOUR_MS = 3600 * 1000;

export const SUBJECTS = [
  "Fix worker pool teardown on window close",
  "Add rename detection to patch parser",
  "Extract diff toolbar composite",
  "Tune traffic-light offsets for hiddenInset",
  "Cap git output at 32 MiB",
  "Wire theme flip into the worker pool",
  "Parse NUL-separated log records",
  "Handle unborn HEAD in commit log",
];

export function fixtureEntries(): LogEntry[] {
  const commits: LogEntry[] = SUBJECTS.map((subject, index) => {
    const sha = index.toString(16).repeat(40).slice(0, 40);
    return {
      kind: "commit",
      commit: {
        sha,
        shortSha: sha.slice(0, 7),
        author: index % 3 === 0 ? "alex" : "mira",
        authoredAt: new Date(Date.now() - (index + 1) * 7 * HOUR_MS).toISOString(),
        subject,
      },
    };
  });
  return [{ kind: "uncommitted" }, ...commits];
}

const FIXTURE_BRANCHES: BranchList = {
  branches: [
    "main",
    "feature/brush-selection",
    "feature/worker-pool",
    "fix/theme-flip",
    "chore/gates",
  ],
  defaultBranch: "main",
  currentBranch: "feature/brush-selection",
};

export const FIXTURE_SESSION_ID = "00000000-0000-4000-8000-000000000000";

export function fixtureComments(): Comment[] {
  return [
    {
      file: "greet.ts",
      side: "additions",
      startLine: 4,
      endLine: 6,
      body: "Extract this into a `formatGreeting` helper — `shout` and `greet` will both want it.",
      severity: "minor",
      tag: "refactor",
      postable:
        "Could the greeting live in a `formatGreeting` helper? [`shout`](greet.ts:5-7) will want the same string, and one helper keeps the two from drifting.",
      id: "c0000000-0000-4000-8000-000000000001",
    },
    {
      file: "added.txt",
      side: "additions",
      startLine: 1,
      endLine: 1,
      body: [
        "**[BUG]** the header is written before the file is opened, so a failed open leaves a *half-written* file behind.",
        "",
        "- move the write under the open",
        "- drop the partial on the error path",
        "",
        "```ts",
        "const handle = await open(path);",
        "await handle.write(HEADER);",
        "```",
      ].join("\n"),
      severity: "blocking",
      tag: "data loss",
      evidence: [
        "```",
        "$ bun test writer",
        "1 failed: leaves no file behind on a failed open",
        "```",
      ].join("\n"),
      id: "c0000000-0000-4000-8000-000000000002",
    },
    {
      file: "greet.ts",
      side: "additions",
      startLine: 80,
      endLine: 82,
      body: "This block moved since the review was written — check it still holds.",
      tag: "pre-existing",
      id: "c0000000-0000-4000-8000-000000000003",
    },
  ];
}

export function summaryComments(): Comment[] {
  type AtArgs = {
    file: string;
    side: "additions" | "deletions";
    startLine: number;
    endLine: number;
  };
  const at = (
    id: number,
    { file, side, startLine, endLine }: AtArgs,
  ): Pick<Comment, "id" | "file" | "side" | "startLine" | "endLine"> => ({
    id: `c5000000-0000-4000-8000-00000000000${id}`,
    file,
    side,
    startLine,
    endLine,
  });
  return [
    {
      ...at(1, { file: "notes.txt", side: "additions", startLine: 6, endLine: 6 }),
      body: "The new trailing entry `f` is never read by the loader, which stops at the fifth line. Either the loader or the list is wrong.",
      severity: "important",
      tag: "question",
      postable:
        "Is `f` meant to be read? The loader in `notes.ts` stops at the fifth line, so it looks like it never will be.",
    },
    {
      ...at(2, { file: "added.txt", side: "additions", startLine: 1, endLine: 1 }),
      body: [
        "**[BUG]** the header is written before the file is opened, so a failed open leaves a *half-written* file behind.",
        "",
        "- move the write under the open",
        "- drop the partial on the error path",
      ].join("\n"),
      severity: "blocking",
      tag: "data loss",
      evidence: [
        "```",
        "$ bun test writer",
        "1 failed: leaves no file behind on a failed open",
        "```",
      ].join("\n"),
      postable:
        "Opening the file before writing the header would keep a failed open from leaving a half-written file behind.",
    },
    {
      ...at(3, { file: "greet.ts", side: "additions", startLine: 5, endLine: 6 }),
      body: '`shout` upper-cases the whole greeting, name included, so `shout("McAllister")` loses its capitals. That may be the point; the tests do not say.',
      severity: "important",
      tag: "decision",
      postable:
        'Should `shout` keep the name\'s own capitals? Today `shout("McAllister")` gives `HI MCALLISTER`.',
    },
    {
      ...at(4, { file: "greet.ts", side: "additions", startLine: 2, endLine: 2 }),
      body: "The greeting changed from `hello` to `hi` with no note in the changelog; callers that match on the string will break.",
      severity: "important",
      evidence: [
        "```",
        "$ rg '\"hello ' --type ts",
        'src/cli/banner.ts:12:  if (line.startsWith("hello ")) {',
        "```",
      ].join("\n"),
    },
    {
      ...at(5, { file: "greet.ts", side: "additions", startLine: 4, endLine: 6 }),
      body: "Extract this into a `formatGreeting` helper — `shout` and `greet` will both want it.",
      severity: "minor",
      tag: "refactor",
      postable:
        "Could the greeting live in a `formatGreeting` helper? [`shout`](greet.ts:5-7) will want the same string.",
    },
    {
      ...at(6, { file: "notes.txt", side: "deletions", startLine: 2, endLine: 2 }),
      body: "The lower-case `b` was the only entry that matched the old style; the list now mixes cases.",
      severity: "minor",
      tag: "pre-existing",
    },
    {
      ...at(7, { file: "doomed.txt", side: "deletions", startLine: 1, endLine: 2 }),
      body: "Nothing else referred to this file, so deleting it is safe; noting it because the commit message does not mention it.",
    },
  ];
}

export function fixtureLayers(): ReviewLayer[] {
  return [
    {
      id: "layer-greeting",
      label: "Add greeting API",
      summary: "New shout() built on greet()",
      description:
        "This layer introduces the public greeting surface. `greet.ts` gains a [`shout()` helper](greet.ts:5-7) that composes over the existing `greet()`, so the two share one formatting path rather than drifting apart.\n\nThe fixture file [added.txt](added.txt) ships alongside as the smoke test — open it to confirm the new entry point reads cleanly. Callers still reach the API through `greet.ts`; nothing downstream changes shape.",
      ranges: [
        { file: "greet.ts", side: "additions", startLine: 4, endLine: 6 },
        { file: "added.txt", side: "additions", startLine: 1, endLine: 2 },
      ],
    },
    {
      id: "layer-housekeeping",
      label: "Housekeeping",
      summary: "The bookkeeping around the new entry point",
      description:
        "Three small slices that share nothing but their smallness: a copy pass, a rename, and a deletion. They are grouped so the reading order can put them together and move on — read the group if you want the whole sweep, or a section if you own that file.",
      ranges: [],
    },
    {
      id: "layer-notes",
      label: "Refresh the notes",
      summary: "Capitalise and extend the list",
      parent: "layer-housekeeping",
      description:
        "Small copy pass over [notes.txt](notes.txt): the second item is capitalised and a new trailing entry is appended. No code path depends on this file — it is reading material only.",
      ranges: [{ file: "notes.txt", side: "additions", startLine: 6, endLine: 6 }],
    },
    {
      id: "layer-rename",
      label: "Reword the greeting",
      summary: "hello → hi (greet.ts, shared with the API layer)",
      parent: "layer-housekeeping",
      ranges: [{ file: "greet.ts", side: "additions", startLine: 2, endLine: 2 }],
    },
    {
      id: "layer-cleanup",
      label: "Delete dead file",
      summary: "Remove doomed.txt",
      parent: "layer-housekeeping",
      ranges: [{ file: "doomed.txt", side: "deletions", startLine: 1, endLine: 2 }],
    },
    {
      id: "layer-legacy",
      label: "Retire legacy config",
      summary: "Range drifted — file no longer in the diff",
      description:
        "This layer targeted [config/legacy.ts](config/legacy.ts), which has since dropped out of the diff — so its file link is inert and soloing it lands on the dead-end. The prose still explains the intent even when the code is gone.",
      ranges: [{ file: "config/legacy.ts", side: "additions", startLine: 10, endLine: 12 }],
    },
  ];
}

export function fixtureOverview(): ReviewOverview {
  return {
    title: "Add a shout() greeting and refresh the notes",
    body: [
      "The greeting API grows a second entry point. `greet.ts` keeps its existing `greet()` and gains [shout()](greet.ts:5-7) on top of it, so both share **one formatting path** instead of drifting apart as callers pick sides — the template [it used to build inline](greet.ts:2@deletions) is gone.",
      "Everything else in the range is bookkeeping: [notes.txt](notes.txt) gets a copy pass, `added.txt` lands as the smoke test for the new entry point, and a dead file goes away. Read the greeting layer first — the rest only makes sense once the shape of the API is in your head.",
      "## Reading order",
      "- `greet.ts` first — the API is the argument of the change\n- [notes.txt](notes.txt) after, *only* if you own the docs\n- the deletion last; it explains itself",
      "> The fixture prose deliberately walks every block the grammar renders, so the doc is its own preview.",
      "```ts\nexport function shout(name: string): string {\n  return `${greet(name).toUpperCase()}!`;\n}\n```",
    ].join("\n\n"),
    verdict: "caution",
  };
}

export const SUMMARY_KEYS = {
  about:
    "Adds `shout()` beside `greet()` on one formatting path, so the two cannot drift, and refreshes the notes.",
  because:
    "One finding blocks it: the header is written before the file is opened, so the first `shout()` on a fresh install drops it.",
} satisfies Pick<ReviewOverview, "about" | "because">;

export function fixtureRecents(): RecentReview[] {
  const rows: [
    hoursAgo: number,
    repo: string,
    title: string | null,
    comments: number,
    progress: RecentReview["progress"],
    verdict: ReviewVerdict | null,
  ][] = [
    [
      1,
      "reviewer",
      "Name tabs after the review, not the repository",
      4,
      { read: 3, total: 11 },
      "caution",
    ],
    [5, "reviewer", "Drop the env-var fallback from settings", 2, null, "ready"],
    [9, "api-server", "Split the ingest worker in two", 7, { read: 14, total: 16 }, "blocked"],
    [26, "api-server", null, 1, null, null],
    [50, "dotfiles", "Move the shell config under XDG", 0, { read: 4, total: 4 }, "ready"],
    [96, "reviewer", "Anchor comments against the real diff", 11, null, null],
    [200, "web-app", "Rewrite the onboarding flow", 3, { read: 1, total: 23 }, "caution"],
    [400, "notes", "Retire the legacy exporter", 5, null, null],
    [1400, "playground", "First pass at the parser", 2, null, null],
  ];
  const reviews: RecentReview[] = rows.map(
    ([hoursAgo, repo, title, comments, progress, verdict], index) => ({
      path: `/Users/demo/.rvw/reviews/${repo}-main-feature-${index}.reviewer`,
      modified: new Date(Date.now() - hoursAgo * HOUR_MS).toISOString(),
      summary: {
        repoPath: `/Users/demo/work/${repo}`,
        repoName: repo,
        base: "main",
        head: index % 3 === 0 ? `feature/branch-${index}` : "a".repeat(40),
        title,
        comments,
        blocking: 0,
        layers: (index % 4) + 1,
        portable: index === 2,
        verdict,
        pr: null,
        pending: 0,
        reviewedHead: null,
      },
      progress,
    }),
  );
  reviews.splice(3, 0, {
    path: "/Users/demo/.rvw/reviews/half-written-emit.reviewer",
    modified: new Date(Date.now() - 20 * HOUR_MS).toISOString(),
    summary: null,
    progress: null,
  });
  return reviews;
}

export const PREVIEW_PR: PullRequest = {
  host: "github.com",
  owner: "acme",
  repo: "widget",
  number: 482,
};

const LONG_PREVIEW_PR: PullRequest = {
  host: "github.com",
  owner: "northwind-platform-engineering",
  repo: "ingest-pipeline-orchestration-service",
  number: 13077,
};

export function seedRecents(reviews: RecentReview[], extra = 0): void {
  const padded = [
    ...reviews,
    ...Array.from({ length: extra }, (_, index) => ({
      path: `/Users/demo/.rvw/reviews/older-${index}.reviewer`,
      modified: new Date(Date.now() - (2000 + index * 24) * HOUR_MS).toISOString(),
      summary: {
        repoPath: "/Users/demo/work/reviewer",
        repoName: "reviewer",
        base: "main",
        head: `feature/old-${index}`,
        title: `An older review (${index})`,
        comments: index % 5,
        blocking: 0,
        layers: 1,
        portable: false,
        verdict: null,
        pr: null,
        pending: 0,
        reviewedHead: null,
      },
      progress: null,
    })),
  ];
  useRecentReviewsStore.setState({
    phase: "loaded",
    dir: "/Users/demo/.rvw/reviews",
    reviews: padded,
    truncated: 0,
    unreadable: false,
    query: "",
    activeIndex: padded.length > 0 ? 0 : -1,
  });
}

export function seedSession(overrides: Partial<SessionSlice>): void {
  const slice = createSessionSlice(
    { id: FIXTURE_SESSION_ID, repo: { path: "/preview/fixture", name: "fixture" } },
    {
      log: { phase: "loaded", entries: fixtureEntries() },
      branches: { phase: "loaded", list: FIXTURE_BRANCHES },
      brush: { anchor: 0, focus: 0 },
      head: FIXTURE_BRANCHES.currentBranch,
      selection: { kind: "uncommitted" },
      diff: { phase: "empty" },
      commitSelection: { kind: "uncommitted" },
      needsDerive: false,
      requestTicket: 1,
      ...overrides,
    },
  );
  useReviewStore.setState({
    boot: "ready",
    sessions: { [slice.id]: slice },
    tabs: [{ kind: "session", id: slice.id }],
    activeSessionId: slice.id,
  });
}

export function previewInfo(overrides: Partial<GitHubPullRequestInfo> = {}): GitHubPullRequestInfo {
  return {
    title: ACTIVITY_TITLE,
    state: "open",
    draft: false,
    base: "main",
    baseIsDefault: true,
    head: ACTIVITY_HEAD,
    author: "mira",
    authorAvatar: "https://avatars.githubusercontent.com/u/583231?s=64",
    headRef: "ws-queue",
    headOwner: null,
    closedAt: null,
    mergedAt: null,
    additions: 214,
    deletions: 87,
    changedFiles: 9,
    body: "",
    ...overrides,
  };
}

export function seedPullRequestDialog(
  kind: "found" | "prepared" | "not-found" | "failure" | "busy",
): void {
  useReviewStore.setState({ boot: "ready", sessions: {}, tabs: [], activeSessionId: null });
  useCliStore.setState({
    cli: { supported: true, installed: true, path: "/usr/local/bin/rvw", shadowedBy: null },
  });
  seedRecents(fixtureRecents(), 14);
  const pr = { host: "github.com", owner: "acme", repo: "widget", number: 482 } as const;
  const root = "/Users/you/Library/Application Support/Reviewer/worktrees";
  const rows: PullRequestWorktree[] = [
    {
      path: `${root}/acme/widget-482`,
      pullRequest: pr,
      checkout: "/Users/you/code/widget",
      head: "4f1c2a9b7d3e5f60718293a4b5c6d7e8f9012345",
      changes: "none",
      branch: null,
      locked: null,
    },
    {
      path: `${root}/acme/widget-471`,
      pullRequest: { ...pr, number: 471 },
      checkout: "/Users/you/code/widget",
      head: "9a8b7c6d5e4f30211203948576afbecd01234567",
      changes: "commits",
      branch: null,
      locked: null,
    },
    {
      path: `${root}/acme/widget-455`,
      pullRequest: { ...pr, number: 455 },
      checkout: "/Users/you/code/widget",
      head: "1a2b3c4d5e6f708192a3b4c5d6e7f80912345678",
      changes: "uncommitted",
      branch: null,
      locked: null,
    },
  ];
  const checkout = {
    repo: { path: "/Users/you/code/widget", name: "widget" },
    remote: "upstream",
  };
  const result = {
    worktree: `${root}/acme/widget-482`,
    head: "4f1c2a9b7d3e5f60718293a4b5c6d7e8f9012345",
    base: kind === "prepared" ? "upstream/release/2.4" : "upstream/main",
    change: "created",
  } as const;
  usePullRequestStore.setState({
    open: true,
    input: "https://github.com/acme/widget/pull/482",
    target: pr,
    checkout:
      kind === "not-found"
        ? { kind: "notFound" }
        : { kind: "found", checkout, suggested: { name: "main", from: "remoteHead" } },
    base: kind === "prepared" ? "release/2.4" : "main",
    info:
      kind === "failure"
        ? { phase: "failed", failure: { code: "notFound" } }
        : {
            phase: "loaded",
            info: previewInfo({
              title: "Retry flaky uploads with exponential backoff",
              draft: kind === "busy",
              base: kind === "prepared" ? "release/2.4" : "main",
              head: "4f1c2a9b7d3e5f60718293a4b5c6d7e8f9012345",
            }),
          },
    busy: kind === "busy" ? "preparing" : null,
    confirmingRemoval: kind === "busy" ? `${root}/acme/widget-482` : null,
    failure: kind === "failure" ? { code: "git", failure: { code: "authFailed" } } : null,
    prepared:
      kind === "prepared"
        ? {
            result,
            prompt: promptFor(
              SETTINGS_DEFAULTS.pullRequestPrompt,
              pr,
              result,
              "/Users/you/Library/Application Support/Reviewer/history/acme/widget-482.md",
            ),
            historyNotice: null,
          }
        : null,
    worktrees: { phase: "loaded", rows: kind === "not-found" ? [] : rows },
  });
}

export const QUEUE_LOGIN = "sam";

export function commitOf(letter: string): CommitSha {
  return letter.repeat(40);
}

type QueueReviewArgs = {
  hoursAgo: number;
  title: string;
  base: string;
  reviewedHead: CommitSha | null;
  extra?: Partial<NonNullable<RecentReview["summary"]>>;
  progress?: RecentReview["progress"];
};

export function queueReview(
  pr: PullRequest,
  { hoursAgo, title, base, reviewedHead, extra = {}, progress = null }: QueueReviewArgs,
): RecentReview {
  return {
    path: `/Users/demo/.rvw/reviews/${pr.repo}-${pr.number}-${hoursAgo}.reviewer`,
    modified: new Date(Date.now() - hoursAgo * HOUR_MS).toISOString(),
    summary: {
      repoPath: `/Users/demo/Library/Application Support/Reviewer/worktrees/${pr.owner}/${pr.repo}-${pr.number}`,
      repoName: `${pr.repo}-${pr.number}`,
      base,
      head: reviewedHead ?? "feature",
      title,
      comments: 0,
      blocking: 0,
      layers: 2,
      portable: false,
      verdict: null,
      pr,
      pending: 0,
      reviewedHead,
      ...extra,
    },
    progress,
  };
}

export const QUEUE_PRS = {
  asked: { ...PREVIEW_PR, number: 501 },
  moved: { host: "github.com", owner: "acme", repo: "api", number: 91 },
  long: LONG_PREVIEW_PR,
  revisions: { ...PREVIEW_PR, number: 490 },
  approved: { ...PREVIEW_PR, number: 486 },
  older: { ...PREVIEW_PR, repo: "gadget", number: 97 },
} as const satisfies Record<string, PullRequest>;

type QueueItemArgs = {
  hoursAgo: number;
  title: string;
  head: CommitSha;
  extra?: Partial<GitHubQueueItem>;
};

export function queueItem(
  pr: PullRequest,
  { hoursAgo, title, head, extra = {} }: QueueItemArgs,
): GitHubQueueItem {
  return {
    pullRequest: pr,
    title,
    author: "sam",
    draft: false,
    updatedAt: new Date(Date.now() - hoursAgo * HOUR_MS).toISOString(),
    base: "main",
    head,
    requested: false,
    mine: null,
    ...extra,
  };
}

function stackItems(hoursAgo: number): GitHubQueueItem[] {
  const layers = [
    [520, "Add the session store's schema", "a"],
    [521, "Read sessions through the new store", "b"],
    [522, "Drop the legacy session cache", "c"],
  ] as const;
  return layers
    .map(([number, title, letter], index) =>
      queueItem(
        { ...PREVIEW_PR, number },
        {
          hoursAgo: hoursAgo + index,
          title: title,
          head: commitOf(letter),
          extra: {
            author: "mira",
            avatar: "https://avatars.githubusercontent.com/u/583231?s=64",
            requested: true,
            base: index === 0 ? "main" : `sessions/layer-${index}`,
            stack: { number: 7, size: 3, trunk: "main", position: index + 1 },
          },
        },
      ),
    )
    .toReversed();
}

function fixtureQueue(): GitHubQueue {
  const at = (hoursAgo: number): string => new Date(Date.now() - hoursAgo * HOUR_MS).toISOString();
  return {
    items: [
      queueItem(QUEUE_PRS.asked, {
        hoursAgo: 2,
        title: "Use websockets for the queue",
        head: commitOf("1"),
        extra: {
          requested: true,
          avatar: "https://avatars.githubusercontent.com/u/9919?s=64",
        },
      }),
      ...stackItems(3),
      queueItem(QUEUE_PRS.revisions, {
        hoursAgo: 5,
        title: "Cache the token lookup",
        head: commitOf("4"),
        extra: { author: "kim" },
      }),
      queueItem(QUEUE_PRS.long, {
        hoursAgo: 8,
        title:
          "Move the ingest pipeline's retry policy out of the orchestrator and into each stage's own configuration",
        head: commitOf("7"),
        extra: {
          author: "a-very-long-github-login-name",
          requested: true,
          mine: { state: "commented", at: at(30), commit: commitOf("7") },
        },
      }),
      queueItem(QUEUE_PRS.moved, {
        hoursAgo: 26,
        title: "Retry uploads with backoff",
        head: commitOf("9"),
        extra: {
          author: "lee",
          mine: { state: "changesRequested", at: at(72), commit: commitOf("8") },
        },
      }),
      queueItem(QUEUE_PRS.approved, {
        hoursAgo: 50,
        title: "Sketch the offline mode",
        head: commitOf("5"),
        extra: {
          draft: true,
          mine: { state: "approved", at: at(60), commit: commitOf("5") },
        },
      }),
      queueItem(QUEUE_PRS.older, {
        hoursAgo: 300,
        title: "Validate settings on read",
        head: commitOf("6"),
        extra: {
          author: "kim",
        },
      }),
    ],
    total: 57,
  };
}

function fixtureQueueRecents(): RecentReview[] {
  const reviews = [
    queueReview(QUEUE_PRS.revisions, {
      hoursAgo: 4,
      title: "Cache lookup: sound, one nit left",
      base: commitOf("3"),
      reviewedHead: commitOf("4"),
      extra: {
        comments: 2,
        verdict: "ready",
      },
      progress: { read: 3, total: 7 },
    }),
    queueReview(QUEUE_PRS.revisions, {
      hoursAgo: 30,
      title: "Cache lookup: the eviction race is fixed",
      base: commitOf("2"),
      reviewedHead: commitOf("3"),
      extra: {
        comments: 1,
        verdict: "caution",
      },
    }),
    queueReview(QUEUE_PRS.revisions, {
      hoursAgo: 75,
      title: "Cache the token lookup: two races",
      base: "main",
      reviewedHead: commitOf("2"),
      extra: {
        comments: 4,
        verdict: "blocked",
        pending: 0,
      },
      progress: { read: 9, total: 9 },
    }),
    queueReview(QUEUE_PRS.moved, {
      hoursAgo: 70,
      title: "Retry uploads: two findings on the backoff cap",
      base: "main",
      reviewedHead: commitOf("8"),
      extra: {
        comments: 4,
        verdict: "caution",
        pending: 2,
      },
    }),
    queueReview(QUEUE_PRS.approved, {
      hoursAgo: 58,
      title: "Offline mode sketch reads well",
      base: "main",
      reviewedHead: commitOf("5"),
      extra: {
        comments: 1,
        verdict: "ready",
      },
    }),
    queueReview(
      { ...PREVIEW_PR, number: 521 },
      {
        hoursAgo: 6,
        title: "Sessions store reads: the cache is still consulted",
        base: "sessions/layer-1",
        reviewedHead: commitOf("a"),
        extra: { comments: 2, verdict: "caution" },
        progress: { read: 4, total: 4 },
      },
    ),
    queueReview(
      { ...PREVIEW_PR, number: 521 },
      {
        hoursAgo: 28,
        title: "Read sessions through the new store: one race",
        base: "sessions/layer-1",
        reviewedHead: commitOf("9"),
        extra: { comments: 3, verdict: "blocked" },
        progress: { read: 6, total: 6 },
      },
    ),
    queueReview(QUEUE_PRS.older, {
      hoursAgo: 310,
      title: "Validate settings on read",
      base: "main",
      reviewedHead: null,
      extra: { comments: 3 },
    }),
    ...fixtureRecents(),
  ];
  return reviews.toSorted(
    (a, b) => new Date(b.modified).getTime() - new Date(a.modified).getTime(),
  );
}

export function seedQueueScene(queue: QueueEntry["queue"] | null): void {
  useReviewStore.setState({ boot: "ready", sessions: {}, tabs: [], activeSessionId: null });
  useCliStore.setState({
    cli: { supported: true, installed: true, path: "/usr/local/bin/rvw", shadowedBy: null },
  });
  useGitHubStore.setState({
    status: { kind: "connected", login: QUEUE_LOGIN },
  });
  seedRecents(fixtureQueueRecents(), 14);
  useReviewQueueStore.setState({
    entry: queue === null ? null : { login: QUEUE_LOGIN, queue, outcomes: {} },
  });
}

export function loadedQueue(value: GitHubQueue = fixtureQueue()): QueueEntry["queue"] {
  return { phase: "loaded", value, fetchedAt: Date.now() };
}

export type PreviewScene = (state: string) => void;
