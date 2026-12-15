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

const NoPayload = z.void();

export const IPC_SCHEMAS = {
  "settings:get": { request: NoPayload, response: Settings },
  "settings:set": { request: Settings, response: NoPayload },
  "cli:status": { request: NoPayload, response: CliStatus },
  "cli:install": { request: NoPayload, response: CliInstallResult },
  "editor:open": { request: EditorOpenRequest, response: EditorOpenResponse },
  "repo:open": { request: NoPayload, response: OpenRepoResponse },
  "review:open": { request: NoPayload, response: ReviewOpenResponse },
  "review:open-path": { request: ReviewOpenPathRequest, response: ReviewOpenResponse },
  "review:locate-repo": { request: ReviewLocateRepoRequest, response: ReviewOpenResponse },
  "reviews:recent": { request: NoPayload, response: RecentReviewsResponse },
  "git:branches": { request: RepoRequest, response: BranchesResponse },
  "git:log": { request: LogRequest, response: LogResponse },
  "git:diff": { request: DiffRequest, response: DiffResponse },
  "git:file-contents": { request: FileContentsRequest, response: FileContentsResponse },
  "pr:locate": { request: PullRequestRequest, response: PullRequestLocateResponse },
  "pr:locate-checkout": { request: PullRequestRequest, response: PullRequestLocateResponse },
  "pr:clone": { request: PullRequestCloneRequest, response: PullRequestLocateResponse },
  "pr:prepare": { request: PullRequestPrepareRequest, response: PullRequestPrepareResponse },
  "pr:worktrees": { request: NoPayload, response: PullRequestWorktreesResponse },
  "pr:remove-worktree": {
    request: PullRequestRemoveWorktreeRequest,
    response: PullRequestRemoveWorktreeResponse,
  },
  "pr:cancel": { request: PullRequestCancelRequest, response: NoPayload },
  "pr:head": { request: PullRequestHeadRequest, response: GitResultOf(CommitSha.nullable()) },
  "pr:history": { request: PullRequestRequest, response: PullRequestHistoryResponse },
  "github:pull-request": { request: GitHubPullRequestRequest, response: GitHubPullRequestResponse },
  "github:compare": { request: GitHubCompareRequest, response: GitHubCompareResponse },
  "github:check-diff": { request: GitHubDiffCheckRequest, response: GitHubDiffCheckResponse },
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
  "command:status": { request: NoPayload, response: AgentCommandStatus },
  "command:propose": { request: CommandProposeRequest, response: CommandProposeResponse },
  "command:remove": { request: NoPayload, response: AgentCommandStatus },
  "command:check": { request: NoPayload, response: AgentCommandStatus },
  "command:run": { request: CommandRunRequest, response: CommandRunResponse },
  "command:runs": { request: NoPayload, response: CommandRunsResponse },
  "command:stop": { request: CommandStopRequest, response: CommandStopResponse },
  "queue-watch:status": { request: NoPayload, response: QueueWatchStatus },
  "queue-watch:seen": { request: NoPayload, response: QueueWatchStatus },
  "auto-review:status": { request: NoPayload, response: AutoReviewStatus },
  "auto-review:confirm": { request: AutoReviewConfirmRequest, response: AutoReviewConfirmResponse },
  "archive:set": { request: ArchiveSetRequest, response: ArchiveSetResponse },
  "local:folders": { request: NoPayload, response: ProjectFolders },
  "local:choose-folders": { request: NoPayload, response: ProjectFoldersChooseResponse },
  "local:remove-folder": { request: ProjectFolderRemoveRequest, response: ProjectFolders },
  "local:branches": { request: LocalBranchesRequest, response: LocalBranchesResponse },
  "local:prepare": { request: LocalPrepareRequest, response: LocalPrepareResponse },
  "sessions:list": { request: NoPayload, response: SessionSnapshot },
  "sessions:create": { request: SessionCreateRequest, response: Session },
  "sessions:update": { request: Session, response: NoPayload },
  "sessions:delete": { request: SessionIdRequest, response: NoPayload },
  "sessions:set-active": { request: SessionIdRequest, response: NoPayload },
  "sessions:reorder": { request: SessionOrderRequest, response: NoPayload },
} as const satisfies Record<IpcChannelName, { request: z.ZodType; response: z.ZodType }>;

export type IpcContract = {
  [Channel in keyof typeof IPC_SCHEMAS]: {
    request: z.infer<(typeof IPC_SCHEMAS)[Channel]["request"]>;
    response: z.infer<(typeof IPC_SCHEMAS)[Channel]["response"]>;
  };
};
