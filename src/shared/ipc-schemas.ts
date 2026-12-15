import * as z from "zod";
import {
  AgentCommandStatus,
  CommandProposeRequest,
  CommandProposeResponse,
  CommandRunRequest,
  CommandRunResponse,
  CommandRunsResponse,
  CommandStopRequest,
  CommandStopResponse,
} from "./agent-command-ipc";
import { CliInstallResult, CliStatus } from "./cli";
import { EditorOpenRequest, EditorOpenResponse } from "./editor-ipc";
import {
  BranchesResponse,
  CommitSha,
  DiffRequest,
  DiffResponse,
  FileContentsRequest,
  FileContentsResponse,
  GitResultOf,
  LogRequest,
  LogResponse,
  OpenRepoResponse,
  RepoRequest,
} from "./git";
import {
  GitHubCompareRequest,
  GitHubCompareResponse,
  GitHubDiffCheckRequest,
  GitHubDiffCheckResponse,
  GitHubPullRequestActivityResponse,
  GitHubPullRequestRequest,
  GitHubPullRequestResponse,
  GitHubQueueRequest,
  GitHubQueueResponse,
} from "./github-ipc";
import {
  GitHubDeletePendingRequest,
  GitHubDeletePendingResponse,
  GitHubPostedRequest,
  GitHubPostedResponse,
  GitHubPostRequest,
  GitHubSubmitRequest,
  GitHubSubmitResponse,
  GitHubPostResponse,
  GitHubStatus,
} from "./github-posting";
import type { IpcChannelName } from "./ipc";
import {
  LocalBranchesRequest,
  LocalBranchesResponse,
  LocalPrepareRequest,
  LocalPrepareResponse,
  ProjectFolderRemoveRequest,
  ProjectFolders,
  ProjectFoldersChooseResponse,
} from "./local-branches-ipc";
import {
  PullRequestCancelRequest,
  PullRequestCloneRequest,
  PullRequestHeadRequest,
  PullRequestHistoryResponse,
  PullRequestLocateResponse,
  PullRequestPrepareRequest,
  PullRequestPrepareResponse,
  PullRequestRemoveWorktreeRequest,
  PullRequestRemoveWorktreeResponse,
  PullRequestRequest,
  PullRequestWorktreesResponse,
} from "./pull-request-ipc";
import {
  RecentReviewsResponse,
  ReviewLocateRepoRequest,
  ReviewOpenPathRequest,
  ReviewOpenResponse,
  ReviewExportRequest,
  ReviewSaveRequest,
  ReviewSaveResponse,
} from "./review-ipc";
import {
  Session,
  SessionCreateRequest,
  SessionIdRequest,
  SessionOrderRequest,
  SessionSnapshot,
} from "./session";
import {
  AutoReviewConfirmRequest,
  AutoReviewConfirmResponse,
  AutoReviewStatus,
  QueueWatchStatus,
} from "./queue-watch-ipc";
import { ArchiveSetRequest, ArchiveSetResponse } from "./archive";
import { Settings } from "./settings";

// One row per channel, and the only place a channel's payload shapes are written down: main
// validates with these schemas (`ipc-registry.ts` looks them up by channel) and `IpcContract`
// below is `z.infer` of the same objects, so the types the renderer compiles against and the
// checks the boundary actually performs are one declaration. A handler can no longer be
// registered against a schema that is not its channel's — there is no second schema to pass.
//
// Split out from `ipc.ts` rather than living in it because this is the one part of the contract
// that holds zod at runtime: `ipc.ts` takes `IpcContract` from here with `import type`, which
// erases entirely, so the sandboxed preload — which bundles `ipc.ts` — still pulls no zod.
// Main is the only side that imports the table for its value.

/** The directions that carry nothing: a menu-driven command's request, a write's answer. One
 * shared instance because a zod schema is immutable and fifteen `z.void()`s said nothing extra. */
const NoPayload = z.void();

/** `satisfies Record<IpcChannelName, …>` is what keeps this table and `IpcChannel` in step:
 * a channel added to one and not the other fails to compile — missing key here, excess key
 * there. The value type is deliberately loose (`z.ZodType`); it is `IpcContract` that pins each
 * entry's meaning, by deriving from it. */
export const IPC_SCHEMAS = {
  "settings:get": { request: NoPayload, response: Settings },
  "settings:set": { request: Settings, response: NoPayload },
  "cli:status": { request: NoPayload, response: CliStatus },
  // Answers with the state *after* the attempt rather than a bare success flag: the banner
  // shows where the launcher landed, and "installed" is a fact on disk either way.
  "cli:install": { request: NoPayload, response: CliInstallResult },
  // A file of a live session, handed to the chosen editor. Answers a typed refusal rather than
  // throwing: which of the four reasons it was is what the reader is shown.
  "editor:open": { request: EditorOpenRequest, response: EditorOpenResponse },
  "repo:open": { request: NoPayload, response: OpenRepoResponse },
  // Dialog: main owns the picker, so the request is void. Path: the renderer
  // supplies the dropped path, guarded in main before use.
  "review:open": { request: NoPayload, response: ReviewOpenResponse },
  "review:open-path": { request: ReviewOpenPathRequest, response: ReviewOpenResponse },
  // Locate: main owns the directory picker, so the request only names which review it is for.
  "review:locate-repo": { request: ReviewLocateRepoRequest, response: ReviewOpenResponse },
  // Answers plainly rather than in a result envelope: "the directory would not open" is a
  // field on the answer (see RecentReviewsResponse), not a failed call.
  "reviews:recent": { request: NoPayload, response: RecentReviewsResponse },
  "review:save-zip": { request: ReviewExportRequest, response: ReviewSaveResponse },
  "review:save-markdown": { request: ReviewSaveRequest, response: ReviewSaveResponse },
  "git:branches": { request: RepoRequest, response: BranchesResponse },
  "git:log": { request: LogRequest, response: LogResponse },
  "git:diff": { request: DiffRequest, response: DiffResponse },
  "git:file-contents": { request: FileContentsRequest, response: FileContentsResponse },
  // Review Pull Request…. The three ways to a checkout answer one shape, so the dialog treats
  // a match, a located repository and a fresh clone alike; the pickers live in main, so their
  // requests name only the pull request.
  "pr:locate": { request: PullRequestRequest, response: PullRequestLocateResponse },
  "pr:locate-checkout": { request: PullRequestRequest, response: PullRequestLocateResponse },
  "pr:clone": { request: PullRequestCloneRequest, response: PullRequestLocateResponse },
  "pr:prepare": { request: PullRequestPrepareRequest, response: PullRequestPrepareResponse },
  // Answers plainly, like `reviews:recent`: a worktree git cannot read is a row, not a failure.
  "pr:worktrees": { request: NoPayload, response: PullRequestWorktreesResponse },
  "pr:remove-worktree": {
    request: PullRequestRemoveWorktreeRequest,
    response: PullRequestRemoveWorktreeResponse,
  },
  // Names the fetch or clone it stops; every other one runs on.
  "pr:cancel": { request: PullRequestCancelRequest, response: NoPayload },
  // A git read like `git:log`, in the same envelope; null is "never fetched", not a failure.
  "pr:head": { request: PullRequestHeadRequest, response: GitResultOf(CommitSha.nullable()) },
  // Written every time, so the answer is a path or the disk's refusal; a GitHub that could not be
  // asked is said in the file, and in `conversation`.
  "pr:history": { request: PullRequestRequest, response: PullRequestHistoryResponse },
  // GitHub's API. Each answers a `GitHubResult` envelope: the parsed value, or a failure code
  // whose sentence the renderer composes (`lib/github-failure-message.ts`).
  "github:pull-request": { request: GitHubPullRequestRequest, response: GitHubPullRequestResponse },
  "github:compare": { request: GitHubCompareRequest, response: GitHubCompareResponse },
  "github:check-diff": { request: GitHubDiffCheckRequest, response: GitHubDiffCheckResponse },
  // Layer C. No response schema here has a field a token could ride in — the parse on the way
  // out is the last check that none does. The status detects gh again while it is not connected.
  "github:status": { request: NoPayload, response: GitHubStatus },
  "github:post-comments": { request: GitHubPostRequest, response: GitHubPostResponse },
  "github:submit-review": { request: GitHubSubmitRequest, response: GitHubSubmitResponse },
  "github:posted": { request: GitHubPostedRequest, response: GitHubPostedResponse },
  "github:delete-pending-comment": {
    request: GitHubDeletePendingRequest,
    response: GitHubDeletePendingResponse,
  },
  "github:pull-request-activity": {
    request: GitHubPullRequestRequest,
    response: GitHubPullRequestActivityResponse,
  },
  "github:review-queue": { request: GitHubQueueRequest, response: GitHubQueueResponse },
  // The reader's command. Propose answers after main's dialog, the status or why it kept nothing;
  // a run answers once the shell has started, and every later change comes as
  // `command:runs-changed`.
  "command:status": { request: NoPayload, response: AgentCommandStatus },
  "command:propose": { request: CommandProposeRequest, response: CommandProposeResponse },
  "command:remove": { request: NoPayload, response: AgentCommandStatus },
  "command:check": { request: NoPayload, response: AgentCommandStatus },
  "command:run": { request: CommandRunRequest, response: CommandRunResponse },
  "command:runs": { request: NoPayload, response: CommandRunsResponse },
  "command:stop": { request: CommandStopRequest, response: CommandStopResponse },
  // Main's background check of the queue. Both answer the status; `seen` after taking the start
  // screen as seen.
  "queue-watch:status": { request: NoPayload, response: QueueWatchStatus },
  "queue-watch:seen": { request: NoPayload, response: QueueWatchStatus },
  "auto-review:status": { request: NoPayload, response: AutoReviewStatus },
  "auto-review:confirm": { request: AutoReviewConfirmRequest, response: AutoReviewConfirmResponse },
  "archive:set": { request: ArchiveSetRequest, response: ArchiveSetResponse },
  // The reader's own branches. Folders are added only through main's dialog, so the choose
  // request is void; a remove names a folder main listed.
  "local:folders": { request: NoPayload, response: ProjectFolders },
  "local:choose-folders": { request: NoPayload, response: ProjectFoldersChooseResponse },
  "local:remove-folder": { request: ProjectFolderRemoveRequest, response: ProjectFolders },
  "local:branches": { request: LocalBranchesRequest, response: LocalBranchesResponse },
  "local:prepare": { request: LocalPrepareRequest, response: LocalPrepareResponse },
  // Session channels answer plainly, not in the GitResult envelope: no git runs
  // here and the store's salvage-on-load semantics mean reads always succeed.
  "sessions:list": { request: NoPayload, response: SessionSnapshot },
  "sessions:create": { request: SessionCreateRequest, response: Session },
  "sessions:update": { request: Session, response: NoPayload },
  "sessions:delete": { request: SessionIdRequest, response: NoPayload },
  "sessions:set-active": { request: SessionIdRequest, response: NoPayload },
  "sessions:reorder": { request: SessionOrderRequest, response: NoPayload },
} as const satisfies Record<IpcChannelName, { request: z.ZodType; response: z.ZodType }>;

/** Single source of truth linking each channel to its wire types; main handlers and the
 * preload bridge are both typechecked against it. Derived, never written: each entry is
 * `z.infer` of the schema the boundary parses with, so the two cannot drift. */
export type IpcContract = {
  [Channel in keyof typeof IPC_SCHEMAS]: {
    request: z.infer<(typeof IPC_SCHEMAS)[Channel]["request"]>;
    response: z.infer<(typeof IPC_SCHEMAS)[Channel]["response"]>;
  };
};
