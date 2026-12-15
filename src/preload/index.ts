import { contextBridge, ipcRenderer, webUtils } from "electron";
import {
  IpcChannel,
  IpcEvent,
  TAB_ORDINAL_EVENTS,
  type IpcChannelName,
  type IpcEventName,
  type IpcRequest,
  type IpcResponse,
  type ReviewerBridge,
} from "../shared/ipc";

// ipcRenderer.invoke returns Promise<any>; this wrapper is what actually ties each
// channel to its contract types, so a channel/payload mix-up fails to compile.
function invoke<Channel extends IpcChannelName>(
  channel: Channel,
  request: IpcRequest<Channel>,
): Promise<IpcResponse<Channel>> {
  return ipcRenderer.invoke(channel, request);
}

/** Menu commands are payload-free: the electron event object is dropped
 * so renderer-side listener signatures stay free of electron types, and any
 * meaning (direction, ordinal) is derived here from the channel constant. */
function subscribeCommand(event: IpcEventName, listener: () => void): () => void {
  const subscription = (): void => listener();
  ipcRenderer.on(event, subscription);
  return () => {
    ipcRenderer.off(event, subscription);
  };
}

const bridge: ReviewerBridge = {
  getSettings: () => invoke(IpcChannel.settingsGet, undefined),
  setSettings: (settings) => invoke(IpcChannel.settingsSet, settings),
  getCliStatus: () => invoke(IpcChannel.cliStatus, undefined),
  installCli: () => invoke(IpcChannel.cliInstall, undefined),
  openInEditor: (request) => invoke(IpcChannel.editorOpen, request),
  openRepo: () => invoke(IpcChannel.repoOpen, undefined),
  openReview: () => invoke(IpcChannel.reviewOpen, undefined),
  openReviewByPath: (request) => invoke(IpcChannel.reviewOpenPath, request),
  locateReviewRepo: (request) => invoke(IpcChannel.reviewLocateRepo, request),
  listRecentReviews: () => invoke(IpcChannel.reviewsRecent, undefined),
  saveReviewZip: (request) => invoke(IpcChannel.reviewSaveZip, request),
  saveReviewMarkdown: (request) => invoke(IpcChannel.reviewSaveMarkdown, request),
  // webUtils stays in the sandboxed preload, never the renderer. A File
  // built in JS (not backed by disk) yields "" — surfaced as null so the caller
  // never invokes with an empty path.
  getPathForFile: (file) => {
    const path = webUtils.getPathForFile(file);
    return path === "" ? null : path;
  },
  listBranches: (request) => invoke(IpcChannel.gitBranches, request),
  getCommitLog: (request) => invoke(IpcChannel.gitLog, request),
  getDiff: (request) => invoke(IpcChannel.gitDiff, request),
  getFileContents: (request) => invoke(IpcChannel.gitFileContents, request),
  locatePullRequestCheckout: (request) => invoke(IpcChannel.pullRequestLocate, request),
  pickPullRequestCheckout: (request) => invoke(IpcChannel.pullRequestLocateCheckout, request),
  clonePullRequestRepo: (request) => invoke(IpcChannel.pullRequestClone, request),
  preparePullRequest: (request) => invoke(IpcChannel.pullRequestPrepare, request),
  listPullRequestWorktrees: () => invoke(IpcChannel.pullRequestWorktrees, undefined),
  removePullRequestWorktree: (request) => invoke(IpcChannel.pullRequestRemoveWorktree, request),
  cancelPullRequest: (request) => invoke(IpcChannel.pullRequestCancel, request),
  getPullRequestHead: (request) => invoke(IpcChannel.pullRequestHead, request),
  writePullRequestHistory: (request) => invoke(IpcChannel.pullRequestHistory, request),
  getGitHubPullRequest: (request) => invoke(IpcChannel.githubPullRequest, request),
  compareGitHubCommits: (request) => invoke(IpcChannel.githubCompare, request),
  checkGitHubDiff: (request) => invoke(IpcChannel.githubCheckDiff, request),
  getGitHubStatus: () => invoke(IpcChannel.githubStatus, undefined),
  postGitHubComments: (request) => invoke(IpcChannel.githubPostComments, request),
  submitGitHubReview: (request) => invoke(IpcChannel.githubSubmitReview, request),
  getGitHubPosted: (request) => invoke(IpcChannel.githubPosted, request),
  deleteGitHubPendingComment: (request) => invoke(IpcChannel.githubDeletePendingComment, request),
  getGitHubPullRequestActivity: (request) => invoke(IpcChannel.githubPullRequestActivity, request),
  getGitHubReviewQueue: (request) => invoke(IpcChannel.githubReviewQueue, request),
  getAgentCommandStatus: () => invoke(IpcChannel.commandStatus, undefined),
  proposeAgentCommand: (request) => invoke(IpcChannel.commandPropose, request),
  removeAgentCommand: () => invoke(IpcChannel.commandRemove, undefined),
  checkAgentCommand: () => invoke(IpcChannel.commandCheck, undefined),
  runAgentCommand: (request) => invoke(IpcChannel.commandRun, request),
  listAgentCommandRuns: () => invoke(IpcChannel.commandRuns, undefined),
  stopAgentCommand: (request) => invoke(IpcChannel.commandStop, request),
  getQueueWatchStatus: () => invoke(IpcChannel.queueWatchStatus, undefined),
  markQueueWatchSeen: () => invoke(IpcChannel.queueWatchSeen, undefined),
  getAutoReviewStatus: () => invoke(IpcChannel.autoReviewStatus, undefined),
  confirmAutoReview: (request) => invoke(IpcChannel.autoReviewConfirm, request),
  setArchived: (request) => invoke(IpcChannel.archiveSet, request),
  listProjectFolders: () => invoke(IpcChannel.projectFolders, undefined),
  chooseProjectFolders: () => invoke(IpcChannel.projectFoldersChoose, undefined),
  removeProjectFolder: (request) => invoke(IpcChannel.projectFolderRemove, request),
  listLocalBranches: (request) => invoke(IpcChannel.localBranches, request),
  prepareLocalBranch: (request) => invoke(IpcChannel.localPrepare, request),
  listSessions: () => invoke(IpcChannel.sessionsList, undefined),
  createSession: (request) => invoke(IpcChannel.sessionsCreate, request),
  updateSession: (session) => invoke(IpcChannel.sessionsUpdate, session),
  deleteSession: (request) => invoke(IpcChannel.sessionsDelete, request),
  setActiveSession: (request) => invoke(IpcChannel.sessionsSetActive, request),
  reorderSessions: (request) => invoke(IpcChannel.sessionsReorder, request),
  onOpenRepoCommand: (listener) => subscribeCommand(IpcEvent.menuOpenRepo, listener),
  onOpenReviewCommand: (listener) => subscribeCommand(IpcEvent.menuOpenReview, listener),
  onOpenRecentReviewsCommand: (listener) =>
    subscribeCommand(IpcEvent.menuOpenRecentReviews, listener),
  onReviewPullRequestCommand: (listener) =>
    subscribeCommand(IpcEvent.menuReviewPullRequest, listener),
  onOpenSettingsCommand: (listener) => subscribeCommand(IpcEvent.menuOpenSettings, listener),
  onToggleSidebarCommand: (listener) => subscribeCommand(IpcEvent.menuToggleSidebar, listener),
  onOpenRepoInEditorCommand: (listener) =>
    subscribeCommand(IpcEvent.menuOpenRepoInEditor, listener),
  onOpenPullRequestOnGitHubCommand: (listener) =>
    subscribeCommand(IpcEvent.menuOpenPullRequestOnGitHub, listener),
  onRefreshPullRequestCommand: (listener) =>
    subscribeCommand(IpcEvent.menuRefreshPullRequest, listener),
  onExportReviewCommand: (listener) => subscribeCommand(IpcEvent.menuExportReview, listener),
  onExportReviewMarkdownCommand: (listener) =>
    subscribeCommand(IpcEvent.menuExportReviewMarkdown, listener),
  onCopyCommentPromptCommand: (listener) =>
    subscribeCommand(IpcEvent.menuCopyCommentPrompt, listener),
  onCopyAllCommentsPromptCommand: (listener) =>
    subscribeCommand(IpcEvent.menuCopyAllCommentsPrompt, listener),
  onSessionsChanged: (listener) => subscribeCommand(IpcEvent.sessionsChanged, listener),
  onGitHubConnectionChanged: (listener) =>
    subscribeCommand(IpcEvent.githubConnectionChanged, listener),
  onAgentCommandRunsChanged: (listener) => subscribeCommand(IpcEvent.commandRunsChanged, listener),
  onQueueWatchChanged: (listener) => subscribeCommand(IpcEvent.queueWatchChanged, listener),
  onQueueWatchShow: (listener) => subscribeCommand(IpcEvent.queueWatchShow, listener),
  onReviewShow: (listener) => subscribeCommand(IpcEvent.reviewShow, listener),
  onNewTabCommand: (listener) => subscribeCommand(IpcEvent.menuNewTab, listener),
  onCloseTabCommand: (listener) => subscribeCommand(IpcEvent.menuCloseTab, listener),
  onCycleTabCommand: (listener) => {
    const unsubscribes = [
      subscribeCommand(IpcEvent.menuNextTab, () => listener("next")),
      subscribeCommand(IpcEvent.menuPreviousTab, () => listener("previous")),
    ];
    return () => {
      for (const unsubscribe of unsubscribes) {
        unsubscribe();
      }
    };
  },
  onHistoryCommand: (listener) => {
    const unsubscribes = [
      subscribeCommand(IpcEvent.menuGoBack, () => listener("back")),
      subscribeCommand(IpcEvent.menuGoForward, () => listener("forward")),
    ];
    return () => {
      for (const unsubscribe of unsubscribes) {
        unsubscribe();
      }
    };
  },
  onActivateTabCommand: (listener) => {
    const unsubscribes = TAB_ORDINAL_EVENTS.map(([ordinal, event]) =>
      subscribeCommand(event, () => listener(ordinal)),
    );
    return () => {
      for (const unsubscribe of unsubscribes) {
        unsubscribe();
      }
    };
  },
};

contextBridge.exposeInMainWorld("reviewer", bridge);
