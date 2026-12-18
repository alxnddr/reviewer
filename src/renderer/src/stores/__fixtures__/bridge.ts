import { vi } from "vitest";
import type { AgentCommandStatus } from "../../../../shared/agent-command-ipc";
import { MULTI_STATUS_PATCH } from "../../../../shared/diff/fixtures";
import type { BranchList, LogEntry } from "../../../../shared/git";
import type { ReviewerBridge } from "../../../../shared/ipc";
import type { QueueWatchStatus } from "../../../../shared/queue-watch-ipc";
import { NO_PROGRESS } from "../../../../shared/review-progress";
import type { Session } from "../../../../shared/session";

export const SESSION_ID = "11111111-1111-4111-8111-111111111111";

export const SHA_A = "a".repeat(40);
export const SHA_B = "b".repeat(40);

export function commitEntry(sha: string): LogEntry {
  return {
    kind: "commit",
    commit: {
      sha,
      shortSha: sha.slice(0, 7),
      author: "t",
      authoredAt: "2026-07-04T00:00:00+00:00",
      subject: "subject",
    },
  };
}

export const DIRTY_ENTRIES: LogEntry[] = [
  { kind: "uncommitted" },
  commitEntry(SHA_A),
  commitEntry(SHA_B),
];

export const BRANCH_LIST: BranchList = {
  branches: ["main", "feature/x"],
  defaultBranch: "main",
  currentBranch: "feature/x",
};

export const NO_COMMAND: AgentCommandStatus = {
  command: null,
  refused: null,
  check: { kind: "notChecked" },
  shell: { name: "zsh", family: "zsh" },
  off: null,
};

export const QUEUE_WATCH_OFF: QueueWatchStatus = {
  every: "off",
  paused: null,
  delivery: { kind: "untried" },
  developerSigned: false,
  lastCheck: null,
  unseen: [],
};

export function makeBridge(overrides: Partial<ReviewerBridge> = {}): ReviewerBridge {
  return {
    getSettings: vi.fn().mockResolvedValue({}),
    setSettings: vi.fn().mockResolvedValue({ ok: true }),
    getCliStatus: vi.fn().mockResolvedValue({
      supported: true,
      installed: true,
      path: "/usr/local/bin/rvw",
      shadowedBy: null,
    }),
    installCli: vi.fn().mockResolvedValue({
      status: {
        supported: true,
        installed: true,
        path: "/usr/local/bin/rvw",
        shadowedBy: null,
      },
      problem: null,
    }),
    openInEditor: vi.fn().mockResolvedValue({ ok: true }),
    openRepo: vi.fn().mockResolvedValue({
      ok: true,
      value: { kind: "opened", repo: { path: "/repo", name: "repo" } },
    }),
    openReview: vi.fn().mockResolvedValue({ ok: true, value: { kind: "canceled" } }),
    openReviewByPath: vi.fn().mockResolvedValue({ ok: true, value: { kind: "canceled" } }),
    locateReviewRepo: vi.fn().mockResolvedValue({ ok: true, value: { kind: "canceled" } }),
    listRecentReviews: vi.fn().mockResolvedValue({
      dir: "/home/dev/.rvw/reviews",
      reviews: [],
      truncated: 0,
      unreadable: false,
    }),
    getPathForFile: vi.fn().mockReturnValue(null),
    listBranches: vi.fn().mockResolvedValue({ ok: true, value: BRANCH_LIST }),
    getCommitLog: vi.fn().mockResolvedValue({ ok: true, value: { entries: DIRTY_ENTRIES } }),
    getDiff: vi.fn().mockResolvedValue({ ok: true, value: { patch: MULTI_STATUS_PATCH } }),
    getFileContents: vi.fn().mockResolvedValue({ ok: true, value: { kind: "absent" } }),
    locatePullRequestCheckout: vi.fn().mockResolvedValue({ ok: true, value: { kind: "notFound" } }),
    pickPullRequestCheckout: vi.fn().mockResolvedValue({ ok: true, value: { kind: "canceled" } }),
    clonePullRequestRepo: vi.fn().mockResolvedValue({ ok: true, value: { kind: "canceled" } }),
    preparePullRequest: vi.fn().mockResolvedValue({
      ok: true,
      value: {
        worktree: "/worktrees/acme/widget-12",
        head: SHA_A,
        base: "origin/main",
        change: "created",
      },
    }),
    listPullRequestWorktrees: vi.fn().mockResolvedValue({ worktrees: [] }),
    removePullRequestWorktree: vi.fn().mockResolvedValue({
      ok: true,
      value: { path: "/worktrees/acme/widget-12" },
    }),
    cancelPullRequest: vi.fn().mockResolvedValue(undefined),
    getPullRequestHead: vi.fn().mockResolvedValue({ ok: true, value: null }),
    writePullRequestHistory: vi.fn().mockResolvedValue({
      ok: true,
      path: "/userData/history/acme/widget-42.md",
      conversation: "unavailable",
    }),
    getGitHubPullRequest: vi.fn().mockResolvedValue({ ok: false, failure: { code: "network" } }),
    compareGitHubCommits: vi.fn().mockResolvedValue({ ok: false, failure: { code: "network" } }),
    checkGitHubDiff: vi.fn().mockResolvedValue({ ok: false, failure: { code: "network" } }),
    getGitHubStatus: vi.fn().mockResolvedValue({ kind: "notInstalled" }),
    postGitHubComments: vi.fn().mockResolvedValue({ ok: false, failure: { code: "noToken" } }),
    submitGitHubReview: vi.fn().mockResolvedValue({ ok: false, failure: { code: "noToken" } }),
    getGitHubPosted: vi.fn().mockResolvedValue({
      ok: true,
      value: { comments: {}, unverified: null },
    }),
    deleteGitHubPendingComment: vi
      .fn()
      .mockResolvedValue({ ok: false, failure: { code: "noToken" } }),
    getGitHubPullRequestActivity: vi
      .fn()
      .mockResolvedValue({ ok: false, failure: { code: "noToken" } }),
    getGitHubReviewQueue: vi.fn().mockResolvedValue({ ok: false, failure: { code: "noToken" } }),
    getAgentCommandStatus: vi.fn().mockResolvedValue(NO_COMMAND),
    proposeAgentCommand: vi.fn().mockResolvedValue({ ok: false, code: "cancelled" }),
    removeAgentCommand: vi.fn().mockResolvedValue(NO_COMMAND),
    checkAgentCommand: vi.fn().mockResolvedValue(NO_COMMAND),
    runAgentCommand: vi.fn().mockResolvedValue({ ok: false, code: "noCommand" }),
    listAgentCommandRuns: vi.fn().mockResolvedValue([]),
    stopAgentCommand: vi.fn().mockResolvedValue({ ok: false, code: "notRunning" }),
    getQueueWatchStatus: vi.fn().mockResolvedValue(QUEUE_WATCH_OFF),
    markQueueWatchSeen: vi.fn().mockResolvedValue(QUEUE_WATCH_OFF),
    getAutoReviewStatus: vi
      .fn()
      .mockResolvedValue({ today: 0, last: null, lastSkip: null, consent: null }),
    confirmAutoReview: vi.fn().mockResolvedValue({ ok: false, code: "cancelled" }),
    setArchived: vi.fn().mockResolvedValue({ ok: true }),
    listProjectFolders: vi.fn().mockResolvedValue([]),
    chooseProjectFolders: vi.fn().mockResolvedValue({ ok: false, code: "cancelled" }),
    removeProjectFolder: vi.fn().mockResolvedValue([]),
    prepareLocalBranch: vi.fn().mockResolvedValue({ ok: false, failure: { code: "notScanned" } }),
    listLocalBranches: vi.fn().mockResolvedValue({
      repos: [],
      branches: [],
      unreadable: [],
      scannedAt: "2026-12-14T00:00:00.000Z",
    }),
    listSessions: vi.fn().mockResolvedValue({ sessions: [], activeSessionId: null }),
    createSession: vi.fn().mockImplementation((request: { source: Session["source"] }) =>
      Promise.resolve({
        id: SESSION_ID,
        source: request.source,
        base: null,
        head: null,
        commitSelection: null,
        selectedFilePath: null,
        scrollTop: 0,
        comments: [],
        layers: [],
        overview: null,
        reviewDiff: null,
        reviewSubrange: null,
        reviewOrigin: null,
        reviewPath: null,
        ...NO_PROGRESS,
      } satisfies Session),
    ),
    updateSession: vi.fn().mockResolvedValue(undefined),
    deleteSession: vi.fn().mockResolvedValue(undefined),
    setActiveSession: vi.fn().mockResolvedValue(undefined),
    reorderSessions: vi.fn().mockResolvedValue(undefined),
    onOpenRepoCommand: vi.fn().mockReturnValue(() => {}),
    onOpenReviewCommand: vi.fn().mockReturnValue(() => {}),
    onOpenRecentReviewsCommand: vi.fn().mockReturnValue(() => {}),
    onReviewPullRequestCommand: vi.fn().mockReturnValue(() => {}),
    onOpenSettingsCommand: vi.fn().mockReturnValue(() => {}),
    onToggleSidebarCommand: vi.fn().mockReturnValue(() => {}),
    onToggleCommentsCommand: vi.fn().mockReturnValue(() => {}),
    onSubmitReviewCommand: vi.fn().mockReturnValue(() => {}),
    onOpenRepoInEditorCommand: vi.fn().mockReturnValue(() => {}),
    onOpenPullRequestOnGitHubCommand: vi.fn().mockReturnValue(() => {}),
    onRefreshPullRequestCommand: vi.fn().mockReturnValue(() => {}),
    onCopyCommentPromptCommand: vi.fn().mockReturnValue(() => {}),
    onCopyAllCommentsPromptCommand: vi.fn().mockReturnValue(() => {}),
    onSessionsChanged: vi.fn().mockReturnValue(() => {}),
    onGitHubConnectionChanged: vi.fn().mockReturnValue(() => {}),
    onAgentCommandRunsChanged: vi.fn().mockReturnValue(() => {}),
    onQueueWatchChanged: vi.fn().mockReturnValue(() => {}),
    onQueueWatchShow: vi.fn().mockReturnValue(() => {}),
    onReviewShow: vi.fn().mockReturnValue(() => {}),
    onNewTabCommand: vi.fn().mockReturnValue(() => {}),
    onCloseTabCommand: vi.fn().mockReturnValue(() => {}),
    onCycleTabCommand: vi.fn().mockReturnValue(() => {}),
    onHistoryCommand: vi.fn().mockReturnValue(() => {}),
    onActivateTabCommand: vi.fn().mockReturnValue(() => {}),
    ...overrides,
  };
}

export function stubBridge(overrides: Partial<ReviewerBridge> = {}): ReviewerBridge {
  const bridge = makeBridge(overrides);
  vi.stubGlobal("window", { reviewer: bridge });
  return bridge;
}
