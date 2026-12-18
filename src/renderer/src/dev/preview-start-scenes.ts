import type { CommitSha } from "../../../shared/git";
import type { RecentReview } from "../../../shared/review-ipc";
import type { ReviewVerdict } from "../../../shared/review";
import { MULTI_STATUS_PATCH } from "../../../shared/diff/fixtures";
import { parsePatch } from "../../../shared/diff/patch";
import { useCliStore } from "../stores/cli";
import { usePullRequestStore } from "../stores/pull-request";
import { useSettingsStore } from "../stores/settings";
import { pullRequestKey, type PullRequest } from "../../../shared/pull-request";
import { useReviewQueueStore } from "../stores/review-queue";
import { useRecentReviewsStore } from "../stores/recent-reviews";
import { useGitHubStore } from "../stores/github";
import type { GitHubStatus } from "../../../shared/github-posting";
import { createSessionSlice, useReviewStore, type SessionSlice } from "../stores/review";
import { useQueueWatchStore } from "../stores/queue-watch";
import { useLocalBranchesStore } from "../stores/local-branches";
import {
  localBranchKey,
  type LocalBranch,
  type LocalRepo,
} from "../../../shared/local-branches-ipc";
import {
  HOUR_MS,
  fixtureComments,
  fixtureLayers,
  fixtureOverview,
  fixtureRecents,
  seedRecents,
  seedSession,
  seedPullRequestDialog,
  QUEUE_LOGIN,
  commitOf,
  queueReview,
  QUEUE_PRS,
  queueItem,
  seedQueueScene,
  loadedQueue,
  type PreviewScene,
} from "./preview-fixtures";

type SiblingSpec = { name: string; title?: string; head?: string; pr?: PullRequest };

function siblingSlice(ordinal: number, spec: SiblingSpec): SessionSlice {
  const digit = (ordinal % 10).toString();
  const { name, title } = spec;
  const repo = { path: `/preview/${name}`, name };
  const head = spec.head ?? `feature/${name}`;
  const review = title === undefined ? null : { ...repo, base: "main", head };
  return createSessionSlice(
    { id: `${digit.repeat(8)}-${digit.repeat(4)}-4000-8000-${digit.repeat(12)}`, repo },
    {
      reviewDiff: review === null ? null : { kind: "refs", base: review.base, head: review.head },
      reviewOrigin:
        review === null
          ? null
          : {
              repo,
              base: review.base,
              head: review.head,
              patch: null,
              reviewedHead: null,
              pr: spec.pr ?? null,
            },
      overview: title === undefined ? null : { title, body: "" },
    },
  );
}

function seedSiblingTabs(before: SiblingSpec[], after: SiblingSpec[]): void {
  const state = useReviewStore.getState();
  const sessions: Record<string, SessionSlice> = {};
  for (const [index, spec] of before.entries()) {
    const sibling = siblingSlice(index + 1, spec);
    sessions[sibling.id] = sibling;
  }
  Object.assign(sessions, state.sessions);
  for (const [index, spec] of after.entries()) {
    const sibling = siblingSlice(before.length + index + 1, spec);
    sessions[sibling.id] = sibling;
  }
  useReviewStore.setState({
    sessions,
    tabs: Object.keys(sessions).map((id) => ({ kind: "session", id })),
  });
}

type StartScene = "connected" | "nogh" | "first";

function seedStartScene(scene: StartScene): void {
  const pr = (owner: string, repo: string, number: number): PullRequest => ({
    host: "github.com",
    owner,
    repo,
    number,
  });
  const P = {
    ready: pr("acme", "widget", 490),
    reading: pr("acme", "billing", 233),
    pending: pr("acme", "widget", 486),
    asked: pr("acme", "widget", 501),
    moved: pr("acme", "api", 91),
    working: pr("northwind", "ingest-pipeline", 13077),
    changes: pr("acme", "widget", 90),
    approved: pr("acme", "web", 1201),
    commented: pr("acme", "widget", 77),
  };
  const at = (hoursAgo: number): string => new Date(Date.now() - hoursAgo * HOUR_MS).toISOString();
  const head = (pull: PullRequest): CommitSha => commitOf(String(pull.number % 10));
  const mineAt = (state: "approved" | "changesRequested" | "commented", pull: PullRequest) => ({
    state,
    at: at(30),
    commit: head(pull),
  });
  const waiting = [
    queueItem(P.changes, {
      hoursAgo: 48,
      title: "Rename the widget loader",
      head: head(P.changes),
      extra: {
        author: "mira",
        mine: mineAt("changesRequested", P.changes),
      },
    }),
    queueItem(P.approved, {
      hoursAgo: 72,
      title: "Bump vite to 7",
      head: head(P.approved),
      extra: {
        author: "renovate",
        mine: mineAt("approved", P.approved),
      },
    }),
    queueItem(P.commented, {
      hoursAgo: 96,
      title: "Drop the legacy cache flag",
      head: head(P.commented),
      extra: {
        author: "mira",
        mine: mineAt("commented", P.commented),
      },
    }),
  ];
  const items = [
    queueItem(P.ready, {
      hoursAgo: 1,
      title: "Cache the token lookup",
      head: head(P.ready),
      extra: {
        author: "kim",
        requested: true,
      },
    }),
    queueItem(P.reading, {
      hoursAgo: 3,
      title: "Split the billing export by account",
      head: head(P.reading),
      extra: {
        author: "ana",
      },
    }),
    queueItem(P.pending, { hoursAgo: 48, title: "Sketch the offline mode", head: head(P.pending) }),
    queueItem(P.asked, {
      hoursAgo: 2,
      title: "Use websockets for the queue",
      head: head(P.asked),
      extra: { requested: true },
    }),
    queueItem(P.moved, {
      hoursAgo: 24,
      title: "Retry uploads with backoff",
      head: head(P.moved),
      extra: { author: "lee" },
    }),
    queueItem(P.working, {
      hoursAgo: 8,
      title: "Move the ingest retry policy into each stage's own configuration",
      head: head(P.working),
      extra: { author: "a-very-long-login", requested: true },
    }),
    ...waiting,
  ];
  type LocalArgs = {
    title: string;
    branch: string;
    verdict: ReviewVerdict;
    progress?: RecentReview["progress"];
  };
  const local = (
    hoursAgo: number,
    { title, branch, verdict, progress = null }: LocalArgs,
  ): RecentReview => ({
    path: `/Users/demo/.rvw/reviews/reviewer-${branch}.reviewer`,
    modified: at(hoursAgo),
    summary: {
      repoPath: "/Users/demo/work/reviewer",
      repoName: "reviewer",
      base: "main",
      head: branch,
      title,
      comments: 2,
      blocking: 0,
      layers: 2,
      portable: false,
      verdict,
      pr: null,
      pending: 0,
      reviewedHead: null,
    },
    progress,
  });
  const reviews: RecentReview[] = [
    queueReview(P.ready, {
      hoursAgo: 1,
      title: "Cache lookup: one blocking finding in the eviction path",
      base: "main",
      reviewedHead: head(P.ready),
      extra: {
        comments: 5,
        blocking: 1,
        verdict: "blocked",
      },
    }),
    queueReview(P.reading, {
      hoursAgo: 3,
      title: "Billing export: sound, two naming nits",
      base: "main",
      reviewedHead: head(P.reading),
      extra: { comments: 6, verdict: "ready" },
      progress: { read: 3, total: 6 },
    }),
    local(5, { title: "because and about in review.md", branch: "because", verdict: "ready" }),
    local(24, {
      title: "Queue watch: the Dock fallback never clears its badge",
      branch: "watch",
      verdict: "caution",
      progress: {
        read: 4,
        total: 4,
      },
    }),
    queueReview(P.moved, {
      hoursAgo: 48,
      title: "Retry uploads: two findings on the backoff cap",
      base: "main",
      reviewedHead: commitOf("8"),
      extra: { comments: 2, verdict: "caution" },
      progress: { read: 5, total: 5 },
    }),
    queueReview(P.pending, {
      hoursAgo: 50,
      title: "Offline mode sketch reads well",
      base: "main",
      reviewedHead: head(P.pending),
      extra: { comments: 4, verdict: "ready", pending: 4 },
      progress: { read: 7, total: 7 },
    }),
    local(96, {
      title: "Settings dialog as tabs",
      branch: "settings-tabs",
      verdict: "ready",
      progress: { read: 9, total: 9 },
    }),
    local(144, {
      title: "Worktree queue keys",
      branch: "queue",
      verdict: "caution",
      progress: { read: 3, total: 3 },
    }),
  ];
  useReviewStore.setState({ boot: "ready", sessions: {}, tabs: [], activeSessionId: null });
  useCliStore.setState({
    cli: {
      supported: true,
      installed: scene !== "first",
      path: "/usr/local/bin/rvw",
      shadowedBy: null,
    },
  });
  const status: GitHubStatus =
    scene === "connected" ? { kind: "connected", login: QUEUE_LOGIN } : { kind: "notInstalled" };
  useGitHubStore.setState({ status });
  if (scene === "first") {
    seedRecents([]);
  } else {
    seedRecents(reviews, 26);
  }
  void useSettingsStore.getState().update({ queueWatch: "10m" });
  useReviewQueueStore.setState({
    entry: {
      login: QUEUE_LOGIN,
      queue: loadedQueue({ items, total: items.length }),
      outcomes: {},
    },
    presses: {
      [pullRequestKey(P.working)]: {
        head: head(P.working),
        at: Date.now() - 4 * 60_000,
        action: { kind: "review" },
      },
    },
  });
  useQueueWatchStore.setState({ marked: new Set([pullRequestKey(P.asked)]) });
}

const STAGE_CONFIG_EARLIER = [
  "Stage config: the loader drops unknown keys",
  "Stage config: defaults read twice",
  "Stage config: schema and loader disagree on retries",
  "Stage config: one finding in the merge",
  "Stage config: env override wins over file",
  "Stage config: the watcher leaks a handle",
  "Stage config: first pass",
  "Stage config: draft of the schema",
  "Stage config: spike",
];

function seedBranchesScene(withFolders: boolean): void {
  if (!withFolders) {
    useLocalBranchesStore.setState({ folders: [], scan: { phase: "idle" } });
    return;
  }
  const at = (hoursAgo: number): string => new Date(Date.now() - hoursAgo * HOUR_MS).toISOString();
  const repos: LocalRepo[] = [
    {
      path: "/Users/demo/code/reviewer",
      name: "reviewer",
      defaultBranch: "main",
      base: "main",
      worktrees: ["/Users/demo/code/reviewer"],
    },
    {
      path: "/Users/demo/code/ingest",
      name: "ingest",
      defaultBranch: "main",
      base: "main",
      worktrees: ["/Users/demo/code/ingest"],
    },
  ];
  type BranchArgs = { name: string; hoursAgo: number; tip: string; ahead: number };
  const branch = (repo: LocalRepo, { name, hoursAgo, tip, ahead }: BranchArgs): LocalBranch => ({
    repo: repo.path,
    name,
    tip: commitOf(tip),
    committedAt: at(hoursAgo),
    ahead,
    checkedOutAt: repo.path,
    appWorktree: `/Users/demo/Library/Application Support/Reviewer/worktrees/local/${repo.name}/${name}`,
  });
  const [reviewer, ingest] = repos as [LocalRepo, LocalRepo];
  const branches = [
    branch(reviewer, { name: "own-branch-reviews", hoursAgo: 0.5, tip: "1", ahead: 4 }),
    branch(ingest, { name: "retry-with-backoff", hoursAgo: 2, tip: "2", ahead: 2 }),
    branch(reviewer, { name: "fix/summary-scroll-return", hoursAgo: 5, tip: "3", ahead: 1 }),
    branch(ingest, { name: "stage-config", hoursAgo: 26, tip: "4", ahead: 7 }),
    branch(reviewer, { name: "settings-branches-tab", hoursAgo: 50, tip: "5", ahead: 3 }),
    branch(reviewer, { name: "spike/zip-worker", hoursAgo: 70, tip: "6", ahead: 2 }),
    branch(ingest, { name: "drop-legacy-flag", hoursAgo: 120, tip: "7", ahead: 1 }),
  ];
  type ReviewOfArgs = {
    reviewedHead: string;
    hoursAgo: number;
    title: string;
    progress: RecentReview["progress"];
    verdict?: ReviewVerdict;
  };
  const reviewOf = (
    of: LocalBranch,
    { reviewedHead, hoursAgo, title, progress, verdict = "caution" }: ReviewOfArgs,
  ): RecentReview => ({
    path: `/Users/demo/.rvw/reviews/${of.name.replaceAll("/", "-")}-${hoursAgo}.reviewer`,
    modified: at(hoursAgo),
    summary: {
      repoPath: of.repo,
      repoName: of.repo.split("/").at(-1) ?? "",
      base: "main",
      head: of.name,
      title,
      comments: 3,
      blocking: 0,
      layers: 2,
      portable: false,
      verdict,
      pr: null,
      pending: 0,
      reviewedHead: commitOf(reviewedHead),
    },
    progress,
  });
  const [, retry, scroll, stage, tab] = branches as [
    LocalBranch,
    LocalBranch,
    LocalBranch,
    LocalBranch,
    LocalBranch,
  ];
  const reviews = [
    reviewOf(retry, {
      reviewedHead: "2",
      hoursAgo: 1,
      title: "Retry with backoff: the jitter is never applied",
      progress: null,
    }),
    reviewOf(scroll, {
      reviewedHead: "3",
      hoursAgo: 4,
      title: "Scroll return: sound, one naming nit",
      progress: { read: 2, total: 6 },
      verdict: "ready",
    }),
    reviewOf(stage, {
      reviewedHead: "9",
      hoursAgo: 30,
      title: "Stage config: two findings in the loader",
      progress: { read: 5, total: 5 },
    }),
    ...STAGE_CONFIG_EARLIER.map((title, index) =>
      reviewOf(stage, {
        reviewedHead: "8",
        hoursAgo: 54 + index * 20,
        title,
        progress: { read: 5, total: 5 },
        verdict: index % 3 === 0 ? "blocked" : "caution",
      }),
    ),
    reviewOf(retry, {
      reviewedHead: "1",
      hoursAgo: 20,
      title: "Retry with backoff: first pass, the cap is unbounded",
      progress: { read: 2, total: 2 },
    }),
    reviewOf(tab, {
      reviewedHead: "5",
      hoursAgo: 48,
      title: "Settings tab: clean",
      progress: { read: 4, total: 4 },
      verdict: "ready",
    }),
  ];
  useRecentReviewsStore.setState((state) => ({ reviews: [...reviews, ...state.reviews] }));
  useLocalBranchesStore.setState({
    folders: ["/Users/demo/code"],
    scan: {
      phase: "loaded",
      value: { repos, branches, unreadable: [], scannedAt: at(0) },
      fetchedAt: Date.now(),
    },
  });
  const working = branches[0];
  if (working !== undefined) {
    useReviewQueueStore.setState((state) => ({
      presses: {
        ...state.presses,
        [localBranchKey(working.repo, working.name)]: {
          head: working.tip,
          at: Date.now() - 3 * 60_000,
          action: { kind: "review" },
        },
      },
    }));
  }
}

function tabsScene(): void {
  const files = parsePatch(MULTI_STATUS_PATCH, "preview:tabs");
  seedSession({
    diff: { phase: "loaded", loadId: 1, files },
    selectedFilePath: files[0]?.path ?? null,
    overview: fixtureOverview(),
    reviewOrigin: {
      repo: { path: "/preview/fixture", name: "fixture" },
      base: "main",
      head: "feature/brush-selection",
      patch: null,
      reviewedHead: null,
      pr: null,
    },
    reviewDiff: { kind: "refs", base: "main", head: "feature/brush-selection" },
  });
  seedSiblingTabs(
    [{ name: "reviewer", title: "Name tabs after the review, not the repository" }],
    [{ name: "web-app" }],
  );
}

function tabsOverflowScene(): void {
  const files = parsePatch(MULTI_STATUS_PATCH, "preview:tabs-overflow");
  seedSession({
    diff: { phase: "loaded", loadId: 1, files },
    selectedFilePath: files[0]?.path ?? null,
  });
  seedSiblingTabs(
    [
      { name: "reviewer", title: "Drop the env-var fallback from settings" },
      { name: "api-server", title: "Split the ingest worker in two" },
      { name: "very-long-repository-name" },
      { name: "dotfiles", title: "Move the shell config under XDG", head: "xdg" },
      { name: "dotfiles", title: "Move the shell config under XDG", head: "xdg-2" },
    ],
    [
      { name: "notes", title: "Retire the legacy exporter" },
      { name: "pierre-diffs" },
      { name: "electron-vite" },
      { name: "playground", title: "First pass at the parser" },
    ],
  );
}

function openFailureScene(): void {
  const files = parsePatch(MULTI_STATUS_PATCH, "preview:open-failure");
  seedSession({
    diff: { phase: "loaded", loadId: 1, files },
    selectedFilePath: files[0]?.path ?? null,
  });
  seedSiblingTabs([{ name: "reviewer" }], []);
  useReviewStore.setState({
    openFailure: { code: "notARepo", path: "/Users/demo/Downloads/not-a-repo" },
  });
}

function startBranchesScene(): void {
  seedStartScene("connected");
  seedBranchesScene(true);
}

function settingsBranchesScene(): void {
  seedStartScene("connected");
  seedBranchesScene(true);
  useSettingsStore.getState().openDialog("branches");
}

function startConnectedScene(state: string): void {
  seedStartScene(state.slice("start-".length) as StartScene);
}

function startQueueScene(): void {
  seedQueueScene(loadedQueue());
}

function startQueueLoadingScene(): void {
  seedQueueScene({ phase: "loading" });
}

function startQueueFailedScene(): void {
  seedQueueScene({ phase: "failed", failure: { code: "unauthorized" } });
}

function startQueueCopiedScene(): void {
  seedQueueScene(loadedQueue());
  useReviewQueueStore.getState().setOutcome(QUEUE_LOGIN, pullRequestKey(QUEUE_PRS.asked), {
    kind: "prompt",
    prompt: "…",
    onClipboard: true,
    historyNotice: null,
    command: { kind: "none" },
  });
}

function noSessionsScene(): void {
  useReviewStore.setState({ boot: "ready", sessions: {}, tabs: [], activeSessionId: null });
  useCliStore.setState({
    cli: { supported: true, installed: true, path: "/usr/local/bin/rvw", shadowedBy: null },
  });
  seedRecents(fixtureRecents(), 14);
}

function startTabScene(): void {
  const files = parsePatch(MULTI_STATUS_PATCH, "preview:start-tab");
  seedSession({
    diff: { phase: "loaded", loadId: 1, files },
    selectedFilePath: files[0]?.path ?? null,
    comments: fixtureComments(),
    layers: fixtureLayers(),
    overview: fixtureOverview(),
    reviewOrigin: {
      repo: { path: "/preview/fixture", name: "fixture" },
      base: "main",
      head: "feature/brush-selection",
      patch: null,
      reviewedHead: null,
      pr: null,
    },
    reviewDiff: { kind: "refs", base: "main", head: "feature/brush-selection" },
  });
  seedSiblingTabs(
    [{ name: "reviewer", title: "Drop the env-var fallback from settings" }],
    [{ name: "web-app" }],
  );
  useReviewStore.getState().openStartTab();
  useCliStore.setState({
    cli: { supported: true, installed: true, path: "/usr/local/bin/rvw", shadowedBy: null },
  });
  seedRecents(fixtureRecents(), 14);
}

function cliShadowedScene(): void {
  const files = parsePatch(MULTI_STATUS_PATCH, "preview:cli-shadowed");
  seedSession({
    diff: { phase: "loaded", loadId: 1, files },
    selectedFilePath: files[0]?.path ?? null,
  });
  useCliStore.setState({
    cli: {
      supported: true,
      installed: true,
      path: "/usr/local/bin/rvw",
      shadowedBy: "~/.local/bin/rvw",
    },
  });
}

function cliBannerScene(): void {
  const files = parsePatch(MULTI_STATUS_PATCH, "preview:cli-banner");
  seedSession({
    diff: { phase: "loaded", loadId: 1, files },
    selectedFilePath: files[0]?.path ?? null,
    comments: fixtureComments(),
  });
  useCliStore.setState({
    cli: { supported: true, installed: false, path: "/usr/local/bin/rvw", shadowedBy: null },
  });
}

function settingsScene(): void {
  seedPullRequestDialog("not-found");
  usePullRequestStore.setState({ open: false });
  useGitHubStore.setState({ status: { kind: "connected", login: "you" } });
  useSettingsStore.getState().openDialog("github");
}

export const START_SCENES: Readonly<Record<string, PreviewScene>> = {
  tabs: tabsScene,
  "tabs-overflow": tabsOverflowScene,
  "open-failure": openFailureScene,
  "start-branches": startBranchesScene,
  "settings-branches": settingsBranchesScene,
  "start-connected": startConnectedScene,
  "start-nogh": startConnectedScene,
  "start-first": startConnectedScene,
  "start-queue": startQueueScene,
  "start-queue-loading": startQueueLoadingScene,
  "start-queue-failed": startQueueFailedScene,
  "start-queue-copied": startQueueCopiedScene,
  "no-sessions": noSessionsScene,
  "start-tab": startTabScene,
  "cli-shadowed": cliShadowedScene,
  "cli-banner": cliBannerScene,
  settings: settingsScene,
};
