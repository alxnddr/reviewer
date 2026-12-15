import type { IpcContract } from "./ipc-schemas";

// Runtime-light on purpose: the sandboxed preload bundles this module, so it must
// not pull zod in — the schemas live in ipc-schemas.ts, whose `IpcContract` arrives
// here as a type and is therefore erased. Main pairs each channel with the same
// table's schemas via registerIpcHandler.
export const IpcChannel = {
  // The reader's settings, whole: main persists them and owns the one that reaches past the
  // renderer (the theme drives nativeTheme and the window background). One pair of channels
  // for all of them — a setting added to `shared/settings.ts` needs no new row here.
  settingsGet: "settings:get",
  settingsSet: "settings:set",
  // The `rvw` launcher, as the first-run guide needs it: where it stands, and the one
  // button that changes that. The install runs in main because it writes outside the app
  // and asks the OS for admin rights to do it.
  cliStatus: "cli:status",
  cliInstall: "cli:install",
  // The first-run guide's one bit of memory, kept beside the theme in app settings.
  // Open in Editor: the renderer names a session and a repo-relative path; main resolves it
  // against that session's checkout, refuses anything outside it, and hands the chosen
  // editor's URL to the OS. The one channel through which the app reaches an editor.
  editorOpen: "editor:open",
  repoOpen: "repo:open",
  // The dialog path shows the picker in main and answers through the invoke; the
  // path variant guards a renderer-supplied (dropped) path. Both hit one guard.
  reviewOpen: "review:open",
  reviewOpenPath: "review:open-path",
  // Locate Repository…: main shows a directory picker and re-seats a review on the pick — an
  // open one by session id, or one that could not open by its artifact path.
  reviewLocateRepo: "review:locate-repo",
  // What `rvw emit` has left in its managed directory, for the recents picker. A read of
  // one folder in main; the renderer never sees a filesystem.
  reviewsRecent: "reviews:recent",
  // Export the curated review: the renderer serializes it (pure generators) and
  // main shows the native save sheet + writes. One channel per format so each
  // carries its own filter and default filename; both share the write seam.
  reviewSaveZip: "review:save-zip",
  reviewSaveMarkdown: "review:save-markdown",
  gitBranches: "git:branches",
  gitLog: "git:log",
  gitDiff: "git:diff",
  // Full text of a file at a ref, for expanding the unchanged lines around a hunk.
  // Modelled on git:diff so the validated boundary + envelope carry over.
  gitFileContents: "git:file-contents",
  // Review Pull Request… (`main/pull-request/`). Main owns every step that touches the disk
  // or a remote — finding a checkout of the pull request's repository, the pickers, the fetch,
  // the worktree — and answers the dialog with paths to show and typed failures to explain.
  pullRequestLocate: "pr:locate",
  pullRequestLocateCheckout: "pr:locate-checkout",
  pullRequestClone: "pr:clone",
  pullRequestPrepare: "pr:prepare",
  pullRequestWorktrees: "pr:worktrees",
  pullRequestRemoveWorktree: "pr:remove-worktree",
  // Cancel: kills the fetch, clone or checkout Review Pull Request… is running. Payload-free —
  // there is only ever the one the dialog started.
  pullRequestCancel: "pr:cancel",
  // The sha the pull request's ref (`pullRequestRef`) resolves to in a review's repo: the pull request's head as last
  // fetched, which Copy & open on GitHub compares with the reviewed commit.
  pullRequestHead: "pr:head",
  // The history an agent reads before it reviews a pull request again: main writes it to a file
  // of its own in userData and answers the path (`main/pull-request/history.ts`). The renderer
  // names the pull request and never a path.
  pullRequestHistory: "pr:history",
  // GitHub's API (`main/github/`), asked only as the reader's `gh`: one pull request's title,
  // state and base, and whether GitHub's own diff of a pull request carries each comment's lines.
  // The renderer names a pull request and gets back parsed values or a typed failure, never a
  // response it would have to trust.
  githubPullRequest: "github:pull-request",
  // How the pull request's head now relates to the commit a review read (`GitHubComparison`).
  githubCompare: "github:compare",
  githubCheckDiff: "github:check-diff",
  // Layer C: how main reaches GitHub, and posting pending comments (`shared/github-posting.ts`).
  // Posting names comments by id — main builds every body from the session it holds; submitting
  // the review is its own channel, sent only from the Post to GitHub sheet's Submit.
  githubStatus: "github:status",
  githubPostComments: "github:post-comments",
  githubSubmitReview: "github:submit-review",
  githubPosted: "github:posted",
  githubDeletePendingComment: "github:delete-pending-comment",
  // What is happening on a pull request: checks, reviewers, threads, the issues it closes. Asked
  // only with a sign-in (`shared/github-ipc.ts`, the activity section).
  githubPullRequestActivity: "github:pull-request-activity",
  // The reader's review queue: the open pull requests they review, each with where their own
  // review stands. Asked only as the reader's `gh` (`shared/github-ipc.ts`, the queue section).
  githubReviewQueue: "github:review-queue",
  // The reader's command (`main/agent-command/`, `shared/agent-command-ipc.ts`): the line Review
  // runs in their login shell, inside the pull request's worktree. Main keeps it and runs it; the
  // window proposes a line, which main keeps only once the reader confirms it in main's own dialog,
  // and a run names a pull request and values, never a path or a program.
  commandStatus: "command:status",
  commandPropose: "command:propose",
  commandRemove: "command:remove",
  commandCheck: "command:check",
  commandRun: "command:run",
  commandRuns: "command:runs",
  commandStop: "command:stop",
  // Main's background check of the review queue (`main/queue-watch/`, `shared/queue-watch-ipc.ts`):
  // how it stands, and the window saying the reader is looking at the start screen.
  queueWatchStatus: "queue-watch:status",
  queueWatchSeen: "queue-watch:seen",
  // Review automatically (`main/queue-watch/auto-review.ts`): today's count, the last start and skip.
  autoReviewStatus: "auto-review:status",
  // Main's own dialog for turning it on or loosening its limits; main keeps what was confirmed.
  autoReviewConfirm: "auto-review:confirm",
  // What the reader put away (`main/archive.ts`, `shared/archive.ts`): one row archived or back.
  // Which rows are archived rides on the rows themselves (`github:review-queue`, `reviews:recent`).
  archiveSet: "archive:set",
  // The reader's own branches (`main/local-branches/`, `shared/local-branches-ipc.ts`): the
  // projects folders main keeps, added only in main's own dialog, and the branches found there.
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

/** Main→renderer pushes. Payload-free by design: a menu click is a command, not
 * data, so nothing needs validation and renderer→main stays invoke-only.
 * The ⌘1…⌘9 tab jumps are nine separate channels for the same reason — the
 * ordinal is the channel, never a payload. */
export const IpcEvent = {
  menuOpenRepo: "menu:open-repo",
  menuOpenReview: "menu:open-review",
  // Toggles the in-app recents picker. A command like the rest of these — the list it shows
  // is read by the renderer over `reviews:recent`, not carried on the event.
  menuOpenRecentReviews: "menu:open-recent-reviews",
  // ⇧⌘P — File ▸ Review Pull Request…, the dialog's only way in (the start screen names two
  // things and stays at two). A toggle, like the recents picker's command.
  menuReviewPullRequest: "menu:review-pull-request",
  // ⌘, — the app menu's Settings… item. A menu command like the rest so the chord fires from
  // inside a text field and under a modal, where the window handlers stand down.
  menuOpenSettings: "menu:open-settings",
  // ⌘B — View ▸ Toggle Sidebar. A menu command for the reason ⌘, is one: the rail is most
  // worth putting away while the diff is being read *and written about*, and a window key
  // handler is deaf inside the comment editor and under a modal.
  menuToggleSidebar: "menu:toggle-sidebar",
  // File ▸ Open Repository in Editor. Payload-free like the rest: which session is "the
  // repository" is the renderer's own state, and the renderer answers by naming the session
  // on `editor:open` — main never takes a directory off the wire.
  menuOpenRepoInEditor: "menu:open-repo-in-editor",
  // File ▸ Open Pull Request on GitHub. Payload-free: the renderer opens the active review's
  // pull request through `window.open`, the https-only door every link takes, so main never
  // takes a URL off the wire for it.
  menuOpenPullRequestOnGitHub: "menu:open-pull-request-on-github",
  // ⌘R — View ▸ Refresh from GitHub: the active review's pull request asked again. Payload-free;
  // which review is active is the renderer's.
  menuRefreshPullRequest: "menu:refresh-pull-request",
  // Export commands: like the open commands they carry no data — the
  // renderer owns the serialize→save flow the same way it owns the open flow.
  menuExportReview: "menu:export-review",
  menuExportReviewMarkdown: "menu:export-review-markdown",
  // The prompt copies (⇧⌘C / ⌥⇧⌘C). Menu commands rather than renderer key handlers so
  // the chord fires whatever holds focus — including inside the diff's shadow root — and
  // so the accelerator and the menu item cannot drift from each other. Payload-free like
  // the rest: which comment is "the one you are on" is the renderer's own state.
  menuCopyCommentPrompt: "menu:copy-comment-prompt",
  menuCopyAllCommentsPrompt: "menu:copy-all-comments-prompt",
  // This main→renderer event carries no data: a CLI/`open-file` import writes the
  // session in main, then fires this so the renderer re-lists via `sessions:list`.
  // The imported path/model never crosses the bridge.
  sessionsChanged: "sessions:changed",
  // Main's GitHub connection is no longer what the window was last told (`main/github/
  // connection.ts`): gh's sign-in was refused or gone, or read again and found changed. Carries
  // nothing — no login, no token, no path; the renderer asks again over `github:status`.
  githubConnectionChanged: "github:connection-changed",
  // A run of the reader's command changed state (started, stopping, ended). Carries nothing; the
  // renderer asks again over `command:runs`, the one answer about runs.
  commandRunsChanged: "command:runs-changed",
  // Main's background check told the reader something, changed what is unseen, paused, or learned
  // how macOS delivers its notifications. Carries nothing; the renderer asks `queue-watch:status`
  // and the queue again, which main's memo answers.
  queueWatchChanged: "queue-watch:changed",
  // A click on the background check's notification: bring the start screen forward. Carries
  // nothing; which pull requests are new is `queue-watch:status`'s to say.
  queueWatchShow: "queue-watch:show",
  // A click on "Review ready", the banner for a review that opened behind: show the session main
  // just made active, whatever tab the window was on. Carries nothing; the re-list says which.
  reviewShow: "review:show",
  // ⌘T. The start screen as a tab of its own: the strip's `+` by the keyboard, and the
  // reason this is a menu command rather than a DOM handler is the reason every other one
  // is — the chord has to fire whatever holds focus, including inside the diff's shadow root.
  menuNewTab: "menu:new-tab",
  menuCloseTab: "menu:close-tab",
  menuNextTab: "menu:next-tab",
  menuPreviousTab: "menu:previous-tab",
  // ⌘[ / ⌘] — Go ▸ Back / Forward, through the active tab's history. Menu commands for the reason
  // the tab chords are: they must fire with focus inside the diff's shadow root. A trackpad swipe
  // arrives on the same two channels (`main/window.ts`), so the renderer has one way in for both.
  // Two channels rather than a direction payload, like the tab cycle: a command carries no data.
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

/** The 1-based tab position a ⌘-digit accelerator names; 9 means the last tab
 * (macOS tabbed-app convention), which the store resolves. */
export type TabOrdinal = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9;

export type TabCycleDirection = "next" | "previous";

/** Which way through a tab's history a Go command moves; derived from the channel in the
 * preload, never read off the wire. */
export type HistoryCommandDirection = "back" | "forward";

/** An ordinal may only pair with its own channel — a mispaired entry (say,
 * `[1, menuActivateTab2]`) fails to typecheck. */
type TabOrdinalEventPair = {
  [Ordinal in TabOrdinal]: readonly [Ordinal, `menu:activate-tab-${Ordinal}`];
}[TabOrdinal];

/** Ordinal ↔ channel pairing shared by the menu (send side) and the preload
 * (subscribe side), so neither can drift from the other. */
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
  /** The stored settings — only the choices made, never the defaults (`shared/settings.ts`). */
  getSettings: () => Promise<IpcResponse<"settings:get">>;
  /** Replaces the stored settings whole: the renderer holds the authoritative copy and sends
   * it back after every change, the way `updateSession` does. */
  setSettings: (settings: IpcRequest<"settings:set">) => Promise<void>;
  /** Whether `rvw` is on the box, and where it goes — re-read on every call. */
  getCliStatus: () => Promise<IpcResponse<"cli:status">>;
  /** Installs the `rvw` launcher (one admin prompt); resolves with where that left it. */
  installCli: () => Promise<IpcResponse<"cli:install">>;
  /** Opens a live session's file in the chosen editor, at a new-file line when given one — or
   * its whole checkout, as a project, on the request's `repo` arm.
   * Refusals are typed (`shared/editor-ipc.ts`), never thrown. */
  openInEditor: (request: IpcRequest<"editor:open">) => Promise<IpcResponse<"editor:open">>;
  openRepo: () => Promise<IpcResponse<"repo:open">>;
  /** File → Open Review…: main shows the native picker and guards the pick. */
  openReview: () => Promise<IpcResponse<"review:open">>;
  /** A dropped review: `path` comes from `getPathForFile`, guarded in main. */
  openReviewByPath: (
    request: IpcRequest<"review:open-path">,
  ) => Promise<IpcResponse<"review:open-path">>;
  /** Locate Repository…: main shows the directory picker, then re-seats the review on the pick. */
  locateReviewRepo: (
    request: IpcRequest<"review:locate-repo">,
  ) => Promise<IpcResponse<"review:locate-repo">>;
  /** The reviews `rvw emit` has written, newest first, for the recents picker. Re-read on
   * every call: the CLI writes into that directory while the app is running, which is the
   * whole point of it, so a cached list would be stale by the time it is looked at. */
  listRecentReviews: () => Promise<IpcResponse<"reviews:recent">>;
  /** Export the curated review as a `.reviewer.zip`: main shows the save sheet and writes the
   * artifact the renderer passes as a sealed review folder, zipped. */
  saveReviewZip: (
    request: IpcRequest<"review:save-zip">,
  ) => Promise<IpcResponse<"review:save-zip">>;
  /** Export the curated review as Markdown: same save seam, Markdown filter. */
  saveReviewMarkdown: (
    request: IpcRequest<"review:save-markdown">,
  ) => Promise<IpcResponse<"review:save-markdown">>;
  /** Resolves a dropped File to its disk path via `webUtils` (preload-only, never
   * the renderer); null when the File is not backed by a file on disk. */
  getPathForFile: (file: File) => string | null;
  listBranches: (request: IpcRequest<"git:branches">) => Promise<IpcResponse<"git:branches">>;
  getCommitLog: (request: IpcRequest<"git:log">) => Promise<IpcResponse<"git:log">>;
  getDiff: (request: IpcRequest<"git:diff">) => Promise<IpcResponse<"git:diff">>;
  /** Full text of a file at a ref, for context expansion; mirrors getDiff. */
  getFileContents: (
    request: IpcRequest<"git:file-contents">,
  ) => Promise<IpcResponse<"git:file-contents">>;
  /** Review Pull Request…: a checkout of the pull request's repository among those the app
   * knows (open tabs, recent reviews, located repositories), or `notFound`. */
  locatePullRequestCheckout: (
    request: IpcRequest<"pr:locate">,
  ) => Promise<IpcResponse<"pr:locate">>;
  /** The directory picker, for a checkout the app did not know; remembered once it matches. */
  pickPullRequestCheckout: (
    request: IpcRequest<"pr:locate-checkout">,
  ) => Promise<IpcResponse<"pr:locate-checkout">>;
  /** The no-checkout fallback: a folder picker, then a blobless partial clone into it. */
  clonePullRequestRepo: (request: IpcRequest<"pr:clone">) => Promise<IpcResponse<"pr:clone">>;
  /** Fetch the pull request's head and base, and give it a worktree. */
  preparePullRequest: (request: IpcRequest<"pr:prepare">) => Promise<IpcResponse<"pr:prepare">>;
  /** The worktrees Review Pull Request… has made, re-read on every call. */
  listPullRequestWorktrees: () => Promise<IpcResponse<"pr:worktrees">>;
  /** Removes one of them — never one with uncommitted changes, never one a tab is reading. */
  removePullRequestWorktree: (
    request: IpcRequest<"pr:remove-worktree">,
  ) => Promise<IpcResponse<"pr:remove-worktree">>;
  /** Stops the fetch or clone started under the operation named, which answers `cancelled`; a
   * checkout already under way is let finish. Any other operation runs on. */
  cancelPullRequest: (request: IpcRequest<"pr:cancel">) => Promise<IpcResponse<"pr:cancel">>;
  /** The pull request's head as last fetched into a repo (`pullRequestRef`), or null. */
  getPullRequestHead: (request: IpcRequest<"pr:head">) => Promise<IpcResponse<"pr:head">>;
  /** Writes the pull request's history for an agent — the earlier reviews here, the reader's marks,
   * what was posted, GitHub's conversation — and answers where. Written on every call, overwriting
   * the last. */
  writePullRequestHistory: (
    request: IpcRequest<"pr:history">,
  ) => Promise<IpcResponse<"pr:history">>;
  /** One pull request as GitHub describes it: title, state, draft, base branch, head. */
  getGitHubPullRequest: (
    request: IpcRequest<"github:pull-request">,
  ) => Promise<IpcResponse<"github:pull-request">>;
  /** How the pull request's head relates to the reviewed commit: commits added, or rewritten. */
  compareGitHubCommits: (
    request: IpcRequest<"github:compare">,
  ) => Promise<IpcResponse<"github:compare">>;
  /** Whether GitHub's own diff of the pull request, at the reviewed commit, carries each anchor. */
  checkGitHubDiff: (
    request: IpcRequest<"github:check-diff">,
  ) => Promise<IpcResponse<"github:check-diff">>;
  /** How main reaches GitHub; gh is looked for again while it is not connected. */
  getGitHubStatus: () => Promise<IpcResponse<"github:status">>;
  /** Posts comments of a review to its pull request as pending (draft) review comments. */
  postGitHubComments: (
    request: IpcRequest<"github:post-comments">,
  ) => Promise<IpcResponse<"github:post-comments">>;
  /** Posts the Ready comments, then submits the reader's pending review as they chose. */
  submitGitHubReview: (
    request: IpcRequest<"github:submit-review">,
  ) => Promise<IpcResponse<"github:submit-review">>;
  /** Where a review's comments stand on GitHub, re-checked when there is something to check. */
  getGitHubPosted: (request: IpcRequest<"github:posted">) => Promise<IpcResponse<"github:posted">>;
  /** Removes one pending draft from the reader's pending review. */
  deleteGitHubPendingComment: (
    request: IpcRequest<"github:delete-pending-comment">,
  ) => Promise<IpcResponse<"github:delete-pending-comment">>;
  getGitHubPullRequestActivity: (
    request: IpcRequest<"github:pull-request-activity">,
  ) => Promise<IpcResponse<"github:pull-request-activity">>;
  /** The open pull requests the reader is a reviewer on, and where their review of each stands —
   * one search, asked as their `gh`; `noToken` without one. Asked on demand by the window. Main's
   * background check (`main/queue-watch/`) asks the same reader on the interval the reader chose. */
  getGitHubReviewQueue: (
    request: IpcRequest<"github:review-queue">,
  ) => Promise<IpcResponse<"github:review-queue">>;
  /** The reader's command as main keeps it: the saved line, what the login shell said of its
   * program, the shell, and why this run will not run it, if it will not. */
  getAgentCommandStatus: () => Promise<IpcResponse<"command:status">>;
  /** Proposes a line: main refuses what it would not keep, else asks the reader in its own dialog,
   * and keeps the line only on their confirm, then checks its program. */
  proposeAgentCommand: (
    request: IpcRequest<"command:propose">,
  ) => Promise<IpcResponse<"command:propose">>;
  /** Forgets the command, with no dialog: it only takes away what runs. */
  removeAgentCommand: () => Promise<IpcResponse<"command:remove">>;
  /** Asks the login shell again whether it finds the command's program. */
  checkAgentCommand: () => Promise<IpcResponse<"command:check">>;
  /** Runs the command for a pull request; answers once the shell has started, or why it did not. */
  runAgentCommand: (request: IpcRequest<"command:run">) => Promise<IpcResponse<"command:run">>;
  /** The latest run of each pull request this launch. */
  listAgentCommandRuns: () => Promise<IpcResponse<"command:runs">>;
  /** Stops a pull request's run: SIGTERM, then SIGKILL after a grace. */
  stopAgentCommand: (request: IpcRequest<"command:stop">) => Promise<IpcResponse<"command:stop">>;
  /** How main's background check of the queue stands: its interval, why it is paused, how this
   * build tells the reader, its last check, and what it told that the reader has not seen. */
  getQueueWatchStatus: () => Promise<IpcResponse<"queue-watch:status">>;
  /** The reader is looking at the start screen: main clears the Dock's count and the notification
   * and takes what is on screen as seen. Answers the status after. */
  markQueueWatchSeen: () => Promise<IpcResponse<"queue-watch:seen">>;
  /** What Review automatically has done: today's count, its last start, and its last skip. */
  getAutoReviewStatus: () => Promise<IpcResponse<"auto-review:status">>;
  /** Asks main to let Review automatically run within these limits, in its own dialog. */
  confirmAutoReview: (
    request: IpcRequest<"auto-review:confirm">,
  ) => Promise<IpcResponse<"auto-review:confirm">>;
  /** Archives one queue row or review, or brings it back. */
  setArchived: (request: IpcRequest<"archive:set">) => Promise<IpcResponse<"archive:set">>;
  /** The projects folders main keeps. */
  listProjectFolders: () => Promise<IpcResponse<"local:folders">>;
  /** Main's folder dialog; the folders chosen are added, and the new list answered. */
  chooseProjectFolders: () => Promise<IpcResponse<"local:choose-folders">>;
  removeProjectFolder: (
    request: IpcRequest<"local:remove-folder">,
  ) => Promise<IpcResponse<"local:remove-folder">>;
  /** The reader's recent branches under the projects folders; memoized in main unless forced. */
  listLocalBranches: (
    request: IpcRequest<"local:branches">,
  ) => Promise<IpcResponse<"local:branches">>;
  /** Makes a scanned branch ready to review: where it is checked out, else main's own worktree of
   * it at its tip, and its history file written. */
  prepareLocalBranch: (
    request: IpcRequest<"local:prepare">,
  ) => Promise<IpcResponse<"local:prepare">>;
  listSessions: () => Promise<IpcResponse<"sessions:list">>;
  createSession: (
    request: IpcRequest<"sessions:create">,
  ) => Promise<IpcResponse<"sessions:create">>;
  /** The debounced write-back sink: the renderer's hydrated copy flows back here. */
  updateSession: (
    session: IpcRequest<"sessions:update">,
  ) => Promise<IpcResponse<"sessions:update">>;
  deleteSession: (
    request: IpcRequest<"sessions:delete">,
  ) => Promise<IpcResponse<"sessions:delete">>;
  setActiveSession: (
    request: IpcRequest<"sessions:set-active">,
  ) => Promise<IpcResponse<"sessions:set-active">>;
  /** Persists the tab strip's order after a drag, so an arrangement survives restart. */
  reorderSessions: (
    request: IpcRequest<"sessions:reorder">,
  ) => Promise<IpcResponse<"sessions:reorder">>;
  /** Subscribes to the File → Open Repository menu command; returns unsubscribe. */
  onOpenRepoCommand: (listener: () => void) => () => void;
  /** Subscribes to the File → Open Review… menu command; returns unsubscribe. */
  onOpenReviewCommand: (listener: () => void) => () => void;
  /** Subscribes to the File → Recent Reviews command (⇧⌘R); returns unsubscribe. */
  onOpenRecentReviewsCommand: (listener: () => void) => () => void;
  /** Subscribes to File ▸ Review Pull Request… (⇧⌘P); returns unsubscribe. */
  onReviewPullRequestCommand: (listener: () => void) => () => void;
  /** Subscribes to the Settings… command (⌘,); returns unsubscribe. */
  onOpenSettingsCommand: (listener: () => void) => () => void;
  /** Subscribes to the View ▸ Toggle Sidebar command (⌘B); returns unsubscribe. */
  onToggleSidebarCommand: (listener: () => void) => () => void;
  /** Subscribes to the File ▸ Open Repository in Editor command; returns unsubscribe. */
  onOpenRepoInEditorCommand: (listener: () => void) => () => void;
  /** Subscribes to the File ▸ Open Pull Request on GitHub command; returns unsubscribe. */
  onOpenPullRequestOnGitHubCommand: (listener: () => void) => () => void;
  /** Subscribes to the View ▸ Refresh from GitHub command (⌘R); returns unsubscribe. */
  onRefreshPullRequestCommand: (listener: () => void) => () => void;
  /** Subscribes to the File → Export Review (.reviewer.zip) command; unsubscribe. */
  onExportReviewCommand: (listener: () => void) => () => void;
  /** Subscribes to the File → Export Review as Markdown command; unsubscribe. */
  onExportReviewMarkdownCommand: (listener: () => void) => () => void;
  /** Subscribes to Copy Comment as Prompt (⇧⌘C); returns unsubscribe. */
  onCopyCommentPromptCommand: (listener: () => void) => () => void;
  /** Subscribes to Copy All Comments as Prompt (⌥⇧⌘C); returns unsubscribe. */
  onCopyAllCommentsPromptCommand: (listener: () => void) => () => void;
  /** Subscribes to the payload-free push fired after a CLI/`open-file` import
   * wrote a session; the listener re-lists (`sessions:list`). Returns unsubscribe. */
  onSessionsChanged: (listener: () => void) => () => void;
  /** Subscribes to main's word that the GitHub status the window holds is out of date; the
   * listener asks again (`github:status`). Returns unsubscribe. */
  onGitHubConnectionChanged: (listener: () => void) => () => void;
  /** Subscribes to main's word that a run of the reader's command changed state; the listener asks
   * again (`command:runs`). Returns unsubscribe. */
  onAgentCommandRunsChanged: (listener: () => void) => () => void;
  /** Subscribes to main's word that the background check changed what it says; the listener asks
   * again (`queue-watch:status`, and the queue). Returns unsubscribe. */
  onQueueWatchChanged: (listener: () => void) => () => void;
  /** Subscribes to a click on the background check's notification; the listener brings the start
   * screen forward. Returns unsubscribe. */
  onQueueWatchShow: (listener: () => void) => () => void;
  onReviewShow: (listener: () => void) => () => void;
  /** Subscribes to the ⌘T New Tab menu command; returns unsubscribe. */
  onNewTabCommand: (listener: () => void) => () => void;
  /** Subscribes to the ⌘W Close Tab menu command; returns unsubscribe. */
  onCloseTabCommand: (listener: () => void) => () => void;
  /** Subscribes to the ⌃Tab / ⌃⇧Tab cycle commands; the direction is derived
   * from the channel in the preload, not read off the wire. */
  onCycleTabCommand: (listener: (direction: TabCycleDirection) => void) => () => void;
  /** Subscribes to Go ▸ Back / Forward (⌘[ / ⌘]) and the trackpad swipe main maps onto them; the
   * direction is derived from the channel in the preload. Returns unsubscribe. */
  onHistoryCommand: (listener: (direction: HistoryCommandDirection) => void) => () => void;
  /** Subscribes to the ⌘1…⌘9 jump commands; the ordinal is derived from the
   * channel in the preload, not read off the wire. */
  onActivateTabCommand: (listener: (ordinal: TabOrdinal) => void) => () => void;
};
