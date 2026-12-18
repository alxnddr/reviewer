import type { CommitSha } from "../../../shared/git";
import type { Comment, ReviewOverview } from "../../../shared/review";
import { MULTI_STATUS_PATCH } from "../../../shared/diff/fixtures";
import { parsePatch } from "../../../shared/diff/patch";
import { usePullRequestStore } from "../stores/pull-request";
import { useSettingsStore } from "../stores/settings";
import { pullRequestKey, type PullRequest } from "../../../shared/pull-request";
import type { PullRequestWorktree } from "../../../shared/pull-request-ipc";
import type { GitHubPullRequestInfo } from "../../../shared/github-ipc";
import { useGitHubStore } from "../stores/github";
import {
  compareKey,
  usePullRequestFactsStore,
  type Loadable,
  type PullRequestFacts,
} from "../stores/pull-request-facts";
import type { GitHubStatus } from "../../../shared/github-posting";
import { NO_POSTING } from "../lib/github-posting";
import { setDescriptionOpen } from "../lib/description-fold";
import { POSTING_HEAD, POSTING_PR, postingScene } from "./preview-posting";
import { usePostSheetStore } from "../stores/post-sheet";
import {
  ACTIVITY_HEAD,
  ACTIVITY_REVIEWED_EARLIER,
  ACTIVITY_SCENES,
  movedSceneActivity,
  type ActivityScene,
} from "./preview-activity";
import {
  HOUR_MS,
  FIXTURE_SESSION_ID,
  fixtureComments,
  summaryComments,
  fixtureLayers,
  fixtureOverview,
  SUMMARY_KEYS,
  PREVIEW_PR,
  seedSession,
  previewInfo,
  seedPullRequestDialog,
  type PreviewScene,
} from "./preview-fixtures";

function summaryPrPostingScene(): void {
  useGitHubStore.setState({ status: { kind: "connected", login: "you" } });
  const files = parsePatch(MULTI_STATUS_PATCH, "preview:summary-posting-summary");
  const comments = summaryComments();
  const [question, blocking, decision, unshared] = comments;
  seedSession({
    diff: { phase: "loaded", loadId: 1, files },
    selectedFilePath: "added.txt",
    comments,
    layers: fixtureLayers(),
    overview: { ...fixtureOverview(), verdict: "blocked" },
    surface: "summary",
    reviewDiff: { kind: "refs", base: "main", head: "ws-queue" },
    reviewOrigin: {
      repo: { path: "/preview/fixture", name: "fixture" },
      base: "main",
      head: "ws-queue",
      patch: null,
      reviewedHead: null,
      pr: PREVIEW_PR,
    },
    reviewPath: "/preview/fixture.reviewer",
    openFindings: new Set(
      [blocking, decision, unshared, question].flatMap((comment) =>
        comment === undefined ? [] : [comment.id],
      ),
    ),
    posting: {
      ...NO_POSTING,
      posted: {
        comments: {
          ...(question === undefined
            ? {}
            : {
                [question.id]: {
                  state: "pending" as const,
                  postable: null,
                  url: "https://github.com/acme/widget/pull/482#discussion_r1910000001",
                },
              }),
          ...(decision === undefined
            ? {}
            : {
                [decision.id]: {
                  state: "submitted" as const,
                  postable: null,
                  url: "https://github.com/acme/widget/pull/482#discussion_r1910000003",
                },
              }),
        },
        unverified: null,
      },
      outcomes:
        blocking === undefined
          ? {}
          : { [blocking.id]: { kind: "failed", failure: { code: "network" } } },
    },
  });
  seedFacts(PREVIEW_PR, { phase: "loaded", value: previewInfo(), fetchedAt: Date.now() });
}

function seedPullRequestOverview(
  pr: PullRequest,
  pending: number,
  title?: string,
  reviewedHead: CommitSha | null = null,
): void {
  const files = parsePatch(MULTI_STATUS_PATCH, `preview:overview-pr-${pending}`);
  const comments = fixtureComments();
  const base = fixtureOverview();
  const overview: ReviewOverview = {
    ...base,
    title: title ?? base.title,
    body: [
      `Follows up #${pr.number - 11} and the design note in acme/handbook#12; the retry loop it replaces was added in 3f2a9c1d and reviewed by @mira. A plain \`#7\` inside code stays code, and [a plain-http page](http://example.com/legacy) is not offered as a link.`,
      base.body,
    ].join("\n\n"),
  };
  seedSession({
    diff: { phase: "loaded", loadId: 1, files },
    selectedFilePath: files[0]?.path ?? null,
    comments,
    layers: fixtureLayers(),
    overview,
    surface: "summary",
    reviewDiff: { kind: "refs", base: "origin/main", head: "f".repeat(40) },
    reviewOrigin: {
      repo: { path: `/preview/${pr.repo}-${pr.number}`, name: `${pr.repo}-${pr.number}` },
      base: "origin/main",
      head: "f".repeat(40),
      patch: null,
      reviewedHead,
      pr,
    },
    reviewPath: "/preview/fixture.reviewer",
    posting: {
      ...NO_POSTING,
      posted: {
        comments: Object.fromEntries(
          comments
            .slice(0, pending)
            .map((comment) => [
              comment.id,
              { state: "pending" as const, postable: null, url: null },
            ]),
        ),
        unverified: null,
      },
    },
  });
}

const NOT_ASKED = { phase: "idle" } as const;

function seedFacts(
  pr: PullRequest,
  info: Loadable<GitHubPullRequestInfo>,
  activity: PullRequestFacts["activity"] = NOT_ASKED,
): void {
  usePullRequestFactsStore.setState({ facts: { [pullRequestKey(pr)]: { pr, info, activity } } });
}

const SETTINGS_GITHUB_SCENES: Readonly<Record<string, GitHubStatus | null>> = {
  "settings-github-ready": { kind: "connected", login: "sam" },
  "settings-github-signed-out": { kind: "signedOut" },
  "settings-github-missing": { kind: "notInstalled" },
};

function seedPullRequestFactsOverview(scene: string): void {
  useGitHubStore.setState({ status: { kind: "notInstalled" } });
  if (scene === "overview-pr-facts-hidden") {
    seedPullRequestOverview(PREVIEW_PR, 0);
    seedFacts(PREVIEW_PR, { phase: "failed", failure: { code: "notFound" } });
    return;
  }
  const merged = scene === "overview-pr-facts-merged";
  const closedAt = new Date(Date.now() - 72 * HOUR_MS).toISOString();
  seedPullRequestOverview(PREVIEW_PR, merged ? 0 : 1);
  seedFacts(PREVIEW_PR, {
    phase: "loaded",
    value: previewInfo(merged ? { state: "merged", mergedAt: closedAt, closedAt } : {}),
    fetchedAt: Date.now(),
  });
}

function previewWorktree(head: CommitSha): PullRequestWorktree {
  return {
    path: "/preview/fixture",
    pullRequest: PREVIEW_PR,
    checkout: "/Users/demo/code/widget",
    head,
    changes: "none",
    branch: null,
    locked: null,
  };
}

function seedPullRequestMovedOverview(scene: string): void {
  const info = previewInfo();
  const forcePushed = scene === "overview-pr-moved-force-pushed";
  const worktree: PullRequestWorktree | null = forcePushed
    ? null
    : previewWorktree(
        scene === "overview-pr-moved-fetched" ? info.head : ACTIVITY_REVIEWED_EARLIER,
      );
  useGitHubStore.setState({ status: { kind: "connected", login: "sam" } });
  seedPullRequestOverview(PREVIEW_PR, 0, undefined, ACTIVITY_REVIEWED_EARLIER);
  usePullRequestFactsStore.setState({
    facts: {
      [pullRequestKey(PREVIEW_PR)]: {
        pr: PREVIEW_PR,
        info: { phase: "loaded", value: info, fetchedAt: Date.now() },
        activity: { phase: "loaded", value: movedSceneActivity(), fetchedAt: Date.now() },
      },
    },
    compares: {
      [compareKey(PREVIEW_PR, ACTIVITY_REVIEWED_EARLIER, info.head)]: {
        phase: "loaded",
        value: forcePushed
          ? { status: "diverged", aheadBy: 4, behindBy: 2 }
          : { status: "ahead", aheadBy: 3, behindBy: 0 },
        fetchedAt: Date.now(),
      },
    },
  });
  usePullRequestStore.setState({
    worktrees: { phase: "loaded", rows: worktree === null ? [] : [worktree] },
  });
}

function sceneActivity(activity: ActivityScene["activity"]): PullRequestFacts["activity"] {
  if (activity === null) {
    return NOT_ASKED;
  }
  if (activity === "loading") {
    return { phase: "loading" };
  }
  return { phase: "loaded", value: activity, fetchedAt: Date.now() };
}

function seedPullRequestActivityOverview(scene: ActivityScene): void {
  seedPullRequestOverview(PREVIEW_PR, scene.pending ?? 0, scene.title, scene.reviewedHead);
  useGitHubStore.setState({ status: scene.status });
  setDescriptionOpen(PREVIEW_PR, scene.descriptionOpen);
  const info = previewInfo({ body: scene.body });
  seedFacts(
    PREVIEW_PR,
    { phase: "loaded", value: info, fetchedAt: Date.now() },
    sceneActivity(scene.activity),
  );
  if (scene.moved !== undefined) {
    usePullRequestFactsStore.setState({
      compares: {
        [compareKey(PREVIEW_PR, scene.reviewedHead, info.head)]: {
          phase: "loaded",
          value: scene.moved,
          fetchedAt: Date.now(),
        },
      },
    });
    usePullRequestStore.setState({
      worktrees: { phase: "loaded", rows: [previewWorktree(scene.reviewedHead)] },
      refetch: null,
    });
  }
}

function seedPullRequestComments(status: GitHubStatus, comments = fixtureComments()): void {
  const files = parsePatch(MULTI_STATUS_PATCH, "preview:comments-pr-connection");
  useGitHubStore.setState({ status });
  seedSession({
    diff: { phase: "loaded", loadId: 1, files },
    selectedFilePath: files[0]?.path ?? null,
    comments,
    reviewDiff: { kind: "refs", base: "main", head: "feature/brush-selection" },
    reviewOrigin: {
      repo: { path: "/preview/fixture", name: "fixture" },
      base: "main",
      head: "feature/brush-selection",
      patch: null,
      reviewedHead: "2".repeat(40),
      pr: { host: "github.com", owner: "acme", repo: "fixture", number: 42 },
    },
    reviewPath: "/preview/fixture.reviewer",
  });
}

export function seedPostingScene(name: string): boolean {
  const scene = postingScene(name);
  if (scene === undefined) {
    return false;
  }
  const files = parsePatch(scene.patch, `preview:${name}`);
  useGitHubStore.setState({ status: scene.status });
  seedSession({
    diff: { phase: "loaded", loadId: 1, files },
    selectedFilePath: files[0]?.path ?? null,
    comments: scene.comments,
    discards: scene.discards,
    reviewDiff: { kind: "refs", base: "main", head: "feature/retry" },
    reviewOrigin: {
      repo: { path: "/preview/widget-42", name: "widget-42" },
      base: "main",
      head: "feature/retry",
      patch: null,
      reviewedHead: POSTING_HEAD,
      pr: POSTING_PR,
    },
    reviewPath: "/preview/widget-42.reviewer",
    githubCheck: scene.check,
    posting: scene.posting,
    ...(scene.opensOn === "overview" ? { overview: fixtureOverview(), surface: "summary" } : {}),
  });
  seedFacts(POSTING_PR, NOT_ASKED, sceneActivity(scene.activity));
  usePostSheetStore.setState({ openFor: scene.sheetOpen ? FIXTURE_SESSION_ID : null });
  return true;
}

function commentsPrScene(): void {
  const files = parsePatch(MULTI_STATUS_PATCH, "preview:comments-pr");
  seedSession({
    diff: { phase: "loaded", loadId: 1, files },
    selectedFilePath: files[0]?.path ?? null,
    comments: fixtureComments(),
    reviewDiff: { kind: "refs", base: "main", head: "feature/brush-selection" },
    reviewOrigin: {
      repo: { path: "/preview/fixture", name: "fixture" },
      base: "main",
      head: "feature/brush-selection",
      patch: null,
      reviewedHead: "2".repeat(40),
      pr: { host: "github.com", owner: "acme", repo: "fixture", number: 42 },
    },
  });
}

function commentsPrPostingScene(state: string): void {
  const files = parsePatch(MULTI_STATUS_PATCH, `preview:${state}`);
  const reviewedHead = "2".repeat(40);
  const [first, second, third] = fixtureComments();
  const comments: Comment[] = [
    ...(first === undefined ? [] : [first]),
    ...(second === undefined
      ? []
      : [
          {
            ...second,
            postable:
              "Opening the file before writing the header would keep a failed open from leaving a half-written file behind.",
          },
        ]),
    ...(third === undefined
      ? []
      : [{ ...third, postable: "Does this still hold after the block moved?" }]),
  ];
  useGitHubStore.setState({
    status: { kind: "connected", login: "you" },
  });
  seedSession({
    diff: { phase: "loaded", loadId: 1, files },
    selectedFilePath: files[0]?.path ?? null,
    comments,
    reviewDiff: { kind: "refs", base: "main", head: "feature/brush-selection" },
    reviewOrigin: {
      repo: { path: "/preview/fixture", name: "fixture" },
      base: "main",
      head: "feature/brush-selection",
      patch: null,
      reviewedHead,
      pr: { host: "github.com", owner: "acme", repo: "fixture", number: 42 },
    },
    reviewPath: "/preview/fixture.reviewer",
    posting: {
      ...NO_POSTING,
      posted: {
        comments: {
          ...(first === undefined
            ? {}
            : {
                [first.id]: {
                  state: "pending" as const,
                  postable: null,
                  url: "https://github.com/acme/fixture/pull/42#discussion_r1910000001",
                },
              }),
          ...(third === undefined
            ? {}
            : {
                [third.id]: {
                  state: "submitted" as const,
                  postable: null,
                  url: "https://github.com/acme/fixture/pull/42#discussion_r1910000003",
                },
              }),
        },
        unverified: null,
      },
      outcomes:
        second === undefined
          ? {}
          : { [second.id]: { kind: "failed", failure: { code: "network" } } },
      headMoved:
        state === "comments-pr-head-moved" && second !== undefined
          ? { head: "9".repeat(40), ids: [second.id], submit: null }
          : null,
    },
  });
}

function summaryPrScene(): void {
  useGitHubStore.setState({
    status: { kind: "connected", login: "you" },
  });
  const files = parsePatch(MULTI_STATUS_PATCH, "preview:summary-pr");
  const base = fixtureOverview();
  seedSession({
    diff: { phase: "loaded", loadId: 1, files },
    selectedFilePath: files[0]?.path ?? null,
    comments: summaryComments(),
    layers: fixtureLayers(),
    overview: { ...base, verdict: "blocked", ...SUMMARY_KEYS },
    surface: "summary",
    reviewDiff: { kind: "refs", base: "main", head: "ws-queue" },
    reviewOrigin: {
      repo: { path: "/preview/fixture", name: "fixture" },
      base: "main",
      head: "ws-queue",
      patch: null,
      reviewedHead: null,
      pr: PREVIEW_PR,
    },
    reviewPath: "/preview/fixture.reviewer",
  });
  seedFacts(PREVIEW_PR, {
    phase: "loaded",
    value: previewInfo(),
    fetchedAt: Date.now(),
  });
}

function overviewPrScene(): void {
  seedPullRequestOverview(PREVIEW_PR, 0);
}

function overviewPrLoadingScene(): void {
  useGitHubStore.setState({
    status: { kind: "connected", login: "sam" },
  });
  seedPullRequestOverview(PREVIEW_PR, 0, undefined, ACTIVITY_HEAD);
  seedFacts(PREVIEW_PR, { phase: "loading" }, { phase: "loading" });
}

function prDialogScene(): void {
  seedPullRequestDialog("prepared");
}

function prDialogFoundScene(): void {
  seedPullRequestDialog("found");
}

function prDialogFailureScene(): void {
  seedPullRequestDialog("failure");
}

function prDialogBusyScene(): void {
  seedPullRequestDialog("busy");
}

function settingsGithubReadyScene(state: string): void {
  seedPullRequestDialog("not-found");
  usePullRequestStore.setState({ open: false });
  useGitHubStore.setState({ status: SETTINGS_GITHUB_SCENES[state] ?? null });
  useSettingsStore.getState().openDialog("github");
}

function overviewPrFactsOpenScene(state: string): void {
  seedPullRequestFactsOverview(state);
}

function overviewPrMovedAheadScene(state: string): void {
  seedPullRequestMovedOverview(state);
}

function overviewPrActivityPassingScene(state: string): void {
  const scene = ACTIVITY_SCENES[state];
  if (scene !== undefined) {
    seedPullRequestActivityOverview(scene);
  }
}

function commentsPrGhScene(): void {
  seedPullRequestComments({ kind: "connected", login: "sam" });
}

function prNoCommentsScene(): void {
  seedPullRequestComments({ kind: "connected", login: "sam" }, []);
}

export const PULL_REQUEST_SCENES: Readonly<Record<string, PreviewScene>> = {
  "comments-pr": commentsPrScene,
  "comments-pr-posting": commentsPrPostingScene,
  "comments-pr-head-moved": commentsPrPostingScene,
  "summary-pr-posting": summaryPrPostingScene,
  "summary-pr": summaryPrScene,
  "overview-pr": overviewPrScene,
  "overview-pr-loading": overviewPrLoadingScene,
  "pr-dialog": prDialogScene,
  "pr-dialog-found": prDialogFoundScene,
  "pr-dialog-failure": prDialogFailureScene,
  "pr-dialog-busy": prDialogBusyScene,
  "settings-github-ready": settingsGithubReadyScene,
  "settings-github-signed-out": settingsGithubReadyScene,
  "settings-github-missing": settingsGithubReadyScene,
  "overview-pr-facts-open": overviewPrFactsOpenScene,
  "overview-pr-facts-merged": overviewPrFactsOpenScene,
  "overview-pr-facts-hidden": overviewPrFactsOpenScene,
  "overview-pr-moved-ahead": overviewPrMovedAheadScene,
  "overview-pr-moved-force-pushed": overviewPrMovedAheadScene,
  "overview-pr-moved-fetched": overviewPrMovedAheadScene,
  "overview-pr-activity-passing": overviewPrActivityPassingScene,
  "overview-pr-activity-failing": overviewPrActivityPassingScene,
  "overview-pr-activity-anonymous": overviewPrActivityPassingScene,
  "overview-pr-activity-everything": overviewPrActivityPassingScene,
  "comments-pr-gh": commentsPrGhScene,
  "pr-no-comments": prNoCommentsScene,
};
