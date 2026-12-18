// The sandboxed preload bundles this file: no runtime import of zod (IpcContract is type-only).
import type { IpcContract } from "./ipc-schemas";

export const IpcChannel = {
  settingsGet: "settings:get",
  settingsSet: "settings:set",
  cliStatus: "cli:status",
  cliInstall: "cli:install",
  editorOpen: "editor:open",
  repoOpen: "repo:open",
  reviewOpen: "review:open",
  reviewOpenPath: "review:open-path",
  reviewLocateRepo: "review:locate-repo",
  reviewsRecent: "reviews:recent",
  gitBranches: "git:branches",
  gitLog: "git:log",
  gitDiff: "git:diff",
  gitFileContents: "git:file-contents",
  pullRequestLocate: "pr:locate",
  pullRequestLocateCheckout: "pr:locate-checkout",
  pullRequestClone: "pr:clone",
  pullRequestPrepare: "pr:prepare",
  pullRequestWorktrees: "pr:worktrees",
  pullRequestRemoveWorktree: "pr:remove-worktree",
  pullRequestCancel: "pr:cancel",
  pullRequestHead: "pr:head",
  pullRequestHistory: "pr:history",
  githubPullRequest: "github:pull-request",
  githubCompare: "github:compare",
  githubCheckDiff: "github:check-diff",
  githubStatus: "github:status",
  githubPostComments: "github:post-comments",
  githubSubmitReview: "github:submit-review",
  githubPosted: "github:posted",
  githubDeletePendingComment: "github:delete-pending-comment",
  githubPullRequestActivity: "github:pull-request-activity",
  githubReviewQueue: "github:review-queue",
  commandStatus: "command:status",
  commandPropose: "command:propose",
  commandRemove: "command:remove",
  commandCheck: "command:check",
  commandRun: "command:run",
  commandRuns: "command:runs",
  commandStop: "command:stop",
  queueWatchStatus: "queue-watch:status",
  queueWatchSeen: "queue-watch:seen",
  autoReviewStatus: "auto-review:status",
  autoReviewConfirm: "auto-review:confirm",
  archiveSet: "archive:set",
  projectFolders: "local:folders",
  projectFoldersChoose: "local:choose-folders",
  projectFolderRemove: "local:remove-folder",
  localBranches: "local:branches",
  localPrepare: "local:prepare",
  sessionsList: "sessions:list",
  sessionsCreate: "sessions:create",
  sessionsUpdate: "sessions:update",
  sessionsDelete: "sessions:delete",
  sessionsSetActive: "sessions:set-active",
  sessionsReorder: "sessions:reorder",
} as const;
export type IpcChannelName = (typeof IpcChannel)[keyof typeof IpcChannel];

export const IpcEvent = {
  menuOpenRepo: "menu:open-repo",
  menuOpenReview: "menu:open-review",
  menuOpenRecentReviews: "menu:open-recent-reviews",
  menuReviewPullRequest: "menu:review-pull-request",
  menuOpenSettings: "menu:open-settings",
  menuToggleSidebar: "menu:toggle-sidebar",
  menuToggleComments: "menu:toggle-comments",
  menuSubmitReview: "menu:submit-review",
  menuOpenRepoInEditor: "menu:open-repo-in-editor",
  menuOpenPullRequestOnGitHub: "menu:open-pull-request-on-github",
  menuRefreshPullRequest: "menu:refresh-pull-request",
  menuCopyCommentPrompt: "menu:copy-comment-prompt",
  menuCopyAllCommentsPrompt: "menu:copy-all-comments-prompt",
  sessionsChanged: "sessions:changed",
  githubConnectionChanged: "github:connection-changed",
  commandRunsChanged: "command:runs-changed",
  queueWatchChanged: "queue-watch:changed",
  queueWatchShow: "queue-watch:show",
  reviewShow: "review:show",
  menuNewTab: "menu:new-tab",
  menuCloseTab: "menu:close-tab",
  menuNextTab: "menu:next-tab",
  menuPreviousTab: "menu:previous-tab",
  menuGoBack: "menu:go-back",
  menuGoForward: "menu:go-forward",
  menuActivateTab1: "menu:activate-tab-1",
  menuActivateTab2: "menu:activate-tab-2",
  menuActivateTab3: "menu:activate-tab-3",
  menuActivateTab4: "menu:activate-tab-4",
  menuActivateTab5: "menu:activate-tab-5",
  menuActivateTab6: "menu:activate-tab-6",
  menuActivateTab7: "menu:activate-tab-7",
  menuActivateTab8: "menu:activate-tab-8",
  menuActivateTab9: "menu:activate-tab-9",
} as const;
export type IpcEventName = (typeof IpcEvent)[keyof typeof IpcEvent];

export type TabOrdinal = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9;

export type TabCycleDirection = "next" | "previous";

type HistoryCommandDirection = "back" | "forward";

type TabOrdinalEventPair = {
  [Ordinal in TabOrdinal]: readonly [Ordinal, `menu:activate-tab-${Ordinal}`];
}[TabOrdinal];

export const TAB_ORDINAL_EVENTS = [
  [1, IpcEvent.menuActivateTab1],
  [2, IpcEvent.menuActivateTab2],
  [3, IpcEvent.menuActivateTab3],
  [4, IpcEvent.menuActivateTab4],
  [5, IpcEvent.menuActivateTab5],
  [6, IpcEvent.menuActivateTab6],
  [7, IpcEvent.menuActivateTab7],
  [8, IpcEvent.menuActivateTab8],
  [9, IpcEvent.menuActivateTab9],
] as const satisfies ReadonlyArray<TabOrdinalEventPair>;

export type IpcRequest<Channel extends IpcChannelName> = IpcContract[Channel]["request"];
export type IpcResponse<Channel extends IpcChannelName> = IpcContract[Channel]["response"];

export type ReviewerBridge = {
  getSettings: () => Promise<IpcResponse<"settings:get">>;
  setSettings: (settings: IpcRequest<"settings:set">) => Promise<void>;
  getCliStatus: () => Promise<IpcResponse<"cli:status">>;
  installCli: () => Promise<IpcResponse<"cli:install">>;
  openInEditor: (request: IpcRequest<"editor:open">) => Promise<IpcResponse<"editor:open">>;
  openRepo: () => Promise<IpcResponse<"repo:open">>;
  openReview: () => Promise<IpcResponse<"review:open">>;
  openReviewByPath: (
    request: IpcRequest<"review:open-path">,
  ) => Promise<IpcResponse<"review:open-path">>;
  locateReviewRepo: (
    request: IpcRequest<"review:locate-repo">,
  ) => Promise<IpcResponse<"review:locate-repo">>;
  listRecentReviews: () => Promise<IpcResponse<"reviews:recent">>;
  getPathForFile: (file: File) => string | null;
  listBranches: (request: IpcRequest<"git:branches">) => Promise<IpcResponse<"git:branches">>;
  getCommitLog: (request: IpcRequest<"git:log">) => Promise<IpcResponse<"git:log">>;
  getDiff: (request: IpcRequest<"git:diff">) => Promise<IpcResponse<"git:diff">>;
  getFileContents: (
    request: IpcRequest<"git:file-contents">,
  ) => Promise<IpcResponse<"git:file-contents">>;
  locatePullRequestCheckout: (
    request: IpcRequest<"pr:locate">,
  ) => Promise<IpcResponse<"pr:locate">>;
  pickPullRequestCheckout: (
    request: IpcRequest<"pr:locate-checkout">,
  ) => Promise<IpcResponse<"pr:locate-checkout">>;
  clonePullRequestRepo: (request: IpcRequest<"pr:clone">) => Promise<IpcResponse<"pr:clone">>;
  preparePullRequest: (request: IpcRequest<"pr:prepare">) => Promise<IpcResponse<"pr:prepare">>;
  listPullRequestWorktrees: () => Promise<IpcResponse<"pr:worktrees">>;
  removePullRequestWorktree: (
    request: IpcRequest<"pr:remove-worktree">,
  ) => Promise<IpcResponse<"pr:remove-worktree">>;
  cancelPullRequest: (request: IpcRequest<"pr:cancel">) => Promise<IpcResponse<"pr:cancel">>;
  getPullRequestHead: (request: IpcRequest<"pr:head">) => Promise<IpcResponse<"pr:head">>;
  writePullRequestHistory: (
    request: IpcRequest<"pr:history">,
  ) => Promise<IpcResponse<"pr:history">>;
  getGitHubPullRequest: (
    request: IpcRequest<"github:pull-request">,
  ) => Promise<IpcResponse<"github:pull-request">>;
  compareGitHubCommits: (
    request: IpcRequest<"github:compare">,
  ) => Promise<IpcResponse<"github:compare">>;
  checkGitHubDiff: (
    request: IpcRequest<"github:check-diff">,
  ) => Promise<IpcResponse<"github:check-diff">>;
  getGitHubStatus: () => Promise<IpcResponse<"github:status">>;
  postGitHubComments: (
    request: IpcRequest<"github:post-comments">,
  ) => Promise<IpcResponse<"github:post-comments">>;
  submitGitHubReview: (
    request: IpcRequest<"github:submit-review">,
  ) => Promise<IpcResponse<"github:submit-review">>;
  getGitHubPosted: (request: IpcRequest<"github:posted">) => Promise<IpcResponse<"github:posted">>;
  deleteGitHubPendingComment: (
    request: IpcRequest<"github:delete-pending-comment">,
  ) => Promise<IpcResponse<"github:delete-pending-comment">>;
  getGitHubPullRequestActivity: (
    request: IpcRequest<"github:pull-request-activity">,
  ) => Promise<IpcResponse<"github:pull-request-activity">>;
  getGitHubReviewQueue: (
    request: IpcRequest<"github:review-queue">,
  ) => Promise<IpcResponse<"github:review-queue">>;
  getAgentCommandStatus: () => Promise<IpcResponse<"command:status">>;
  proposeAgentCommand: (
    request: IpcRequest<"command:propose">,
  ) => Promise<IpcResponse<"command:propose">>;
  removeAgentCommand: () => Promise<IpcResponse<"command:remove">>;
  checkAgentCommand: () => Promise<IpcResponse<"command:check">>;
  runAgentCommand: (request: IpcRequest<"command:run">) => Promise<IpcResponse<"command:run">>;
  listAgentCommandRuns: () => Promise<IpcResponse<"command:runs">>;
  stopAgentCommand: (request: IpcRequest<"command:stop">) => Promise<IpcResponse<"command:stop">>;
  getQueueWatchStatus: () => Promise<IpcResponse<"queue-watch:status">>;
  markQueueWatchSeen: () => Promise<IpcResponse<"queue-watch:seen">>;
  getAutoReviewStatus: () => Promise<IpcResponse<"auto-review:status">>;
  confirmAutoReview: (
    request: IpcRequest<"auto-review:confirm">,
  ) => Promise<IpcResponse<"auto-review:confirm">>;
  setArchived: (request: IpcRequest<"archive:set">) => Promise<IpcResponse<"archive:set">>;
  listProjectFolders: () => Promise<IpcResponse<"local:folders">>;
  chooseProjectFolders: () => Promise<IpcResponse<"local:choose-folders">>;
  removeProjectFolder: (
    request: IpcRequest<"local:remove-folder">,
  ) => Promise<IpcResponse<"local:remove-folder">>;
  listLocalBranches: (
    request: IpcRequest<"local:branches">,
  ) => Promise<IpcResponse<"local:branches">>;
  prepareLocalBranch: (
    request: IpcRequest<"local:prepare">,
  ) => Promise<IpcResponse<"local:prepare">>;
  listSessions: () => Promise<IpcResponse<"sessions:list">>;
  createSession: (
    request: IpcRequest<"sessions:create">,
  ) => Promise<IpcResponse<"sessions:create">>;
  updateSession: (
    session: IpcRequest<"sessions:update">,
  ) => Promise<IpcResponse<"sessions:update">>;
  deleteSession: (
    request: IpcRequest<"sessions:delete">,
  ) => Promise<IpcResponse<"sessions:delete">>;
  setActiveSession: (
    request: IpcRequest<"sessions:set-active">,
  ) => Promise<IpcResponse<"sessions:set-active">>;
  reorderSessions: (
    request: IpcRequest<"sessions:reorder">,
  ) => Promise<IpcResponse<"sessions:reorder">>;
  onOpenRepoCommand: (listener: () => void) => () => void;
  onOpenReviewCommand: (listener: () => void) => () => void;
  onOpenRecentReviewsCommand: (listener: () => void) => () => void;
  onReviewPullRequestCommand: (listener: () => void) => () => void;
  onOpenSettingsCommand: (listener: () => void) => () => void;
  onToggleSidebarCommand: (listener: () => void) => () => void;
  onToggleCommentsCommand: (listener: () => void) => () => void;
  onSubmitReviewCommand: (listener: () => void) => () => void;
  onOpenRepoInEditorCommand: (listener: () => void) => () => void;
  onOpenPullRequestOnGitHubCommand: (listener: () => void) => () => void;
  onRefreshPullRequestCommand: (listener: () => void) => () => void;
  onCopyCommentPromptCommand: (listener: () => void) => () => void;
  onCopyAllCommentsPromptCommand: (listener: () => void) => () => void;
  onSessionsChanged: (listener: () => void) => () => void;
  onGitHubConnectionChanged: (listener: () => void) => () => void;
  onAgentCommandRunsChanged: (listener: () => void) => () => void;
  onQueueWatchChanged: (listener: () => void) => () => void;
  onQueueWatchShow: (listener: () => void) => () => void;
  onReviewShow: (listener: () => void) => () => void;
  onNewTabCommand: (listener: () => void) => () => void;
  onCloseTabCommand: (listener: () => void) => () => void;
  onCycleTabCommand: (listener: (direction: TabCycleDirection) => void) => () => void;
  onHistoryCommand: (listener: (direction: HistoryCommandDirection) => void) => () => void;
  onActivateTabCommand: (listener: (ordinal: TabOrdinal) => void) => () => void;
};
