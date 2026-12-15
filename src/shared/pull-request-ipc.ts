import * as z from "zod";
import {
  BranchName,
  CommitSha,
  GitFailure,
  isGitBranchName,
  RepoInfo,
  RepoPath,
  ReviewRef,
} from "./git";
import { GitHubPullRequest, PullRequest } from "./pull-request";

export const RemoteName = BranchName;
export type RemoteName = z.infer<typeof RemoteName>;

export const PullRequestBase = BranchName.refine(isGitBranchName, {
  error: "Not a branch name git accepts",
});
export type PullRequestBase = z.infer<typeof PullRequestBase>;

export const PullRequestCheckout = z.object({ repo: RepoInfo, remote: RemoteName });
export type PullRequestCheckout = z.infer<typeof PullRequestCheckout>;

export const BaseSuggestion = z.object({
  name: BranchName,
  from: z.enum(["remoteHead", "localDefault", "api"]),
});
export type BaseSuggestion = z.infer<typeof BaseSuggestion>;

export const PullRequestLocateOutcome = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("found"),
    checkout: PullRequestCheckout,
    base: BaseSuggestion.nullable(),
  }),
  z.object({ kind: z.literal("notFound") }),
  z.object({ kind: z.literal("canceled") }),
]);
export type PullRequestLocateOutcome = z.infer<typeof PullRequestLocateOutcome>;

export const PullRequestFailure = z.discriminatedUnion("code", [
  z.object({ code: z.literal("git"), failure: GitFailure }),
  z.object({ code: z.literal("noMatchingRemote"), repo: RepoPath }),
  z.object({ code: z.literal("prNotFound") }),
  z.object({ code: z.literal("baseNotFound"), base: BranchName }),
  z.object({
    code: z.literal("worktreeDirty"),
    path: RepoPath,
    reason: z.enum(["uncommitted", "commits"]),
  }),
  z.object({ code: z.literal("worktreeOnBranch"), path: RepoPath, branch: z.string().max(255) }),
  z.object({
    code: z.literal("worktreeLocked"),
    path: RepoPath,
    checkout: RepoPath,
    reason: z.string().max(512),
  }),
  z.object({ code: z.literal("worktreePathTaken"), path: RepoPath }),
  z.object({ code: z.literal("worktreeOpen"), path: RepoPath }),
  z.object({ code: z.literal("notAWorktree"), path: z.string().max(4096) }),
  z.object({ code: z.literal("cloneTargetExists"), path: RepoPath }),
  z.object({ code: z.literal("cancelled") }),
]);
export type PullRequestFailure = z.infer<typeof PullRequestFailure>;

function resultOf<Value extends z.ZodType>(value: Value) {
  return z.discriminatedUnion("ok", [
    z.object({ ok: z.literal(true), value }),
    z.object({ ok: z.literal(false), failure: PullRequestFailure }),
  ]);
}

export type PullRequestResult<T> =
  | { ok: true; value: T }
  | { ok: false; failure: PullRequestFailure };

export const PullRequestRequest = z.object({ pullRequest: PullRequest });
export type PullRequestRequest = z.infer<typeof PullRequestRequest>;

export const PullRequestOperation = z.uuid();
export type PullRequestOperation = z.infer<typeof PullRequestOperation>;

export const PullRequestCloneRequest = z.object({
  pullRequest: PullRequest,
  operation: PullRequestOperation,
});
export type PullRequestCloneRequest = z.infer<typeof PullRequestCloneRequest>;

export const PullRequestCancelRequest = z.object({ operation: PullRequestOperation });
export type PullRequestCancelRequest = z.infer<typeof PullRequestCancelRequest>;

export const PullRequestLocateResponse = resultOf(PullRequestLocateOutcome);
export type PullRequestLocateResponse = PullRequestResult<PullRequestLocateOutcome>;

export const PullRequestPrepareRequest = z.object({
  pullRequest: PullRequest,
  checkout: z.object({ repoPath: RepoPath, remote: RemoteName }),
  base: PullRequestBase,
  operation: PullRequestOperation,
});
export type PullRequestPrepareRequest = z.infer<typeof PullRequestPrepareRequest>;

export const WorktreeChange = z.enum(["created", "moved", "current"]);
export type WorktreeChange = z.infer<typeof WorktreeChange>;

export const PreparedPullRequest = z.object({
  worktree: RepoPath,
  head: CommitSha,
  base: ReviewRef,
  change: WorktreeChange,
});
export type PreparedPullRequest = z.infer<typeof PreparedPullRequest>;

export const PullRequestPrepareResponse = resultOf(PreparedPullRequest);
export type PullRequestPrepareResponse = PullRequestResult<PreparedPullRequest>;

export const WorktreeChanges = z.enum(["none", "uncommitted", "commits"]);
export type WorktreeChanges = z.infer<typeof WorktreeChanges>;

export const PullRequestWorktree = z.object({
  path: RepoPath,
  pullRequest: GitHubPullRequest,
  checkout: RepoPath.nullable(),
  head: CommitSha.nullable(),
  changes: WorktreeChanges,
  branch: z.string().max(255).nullable(),
  locked: z.string().max(512).nullable(),
});
export type PullRequestWorktree = z.infer<typeof PullRequestWorktree>;

export const PullRequestWorktreesResponse = z.object({
  worktrees: z.array(PullRequestWorktree),
});
export type PullRequestWorktreesResponse = z.infer<typeof PullRequestWorktreesResponse>;

export const PullRequestRemoveWorktreeRequest = z.object({ path: RepoPath });
export type PullRequestRemoveWorktreeRequest = z.infer<typeof PullRequestRemoveWorktreeRequest>;

export const PullRequestRemoveWorktreeResponse = resultOf(z.object({ path: RepoPath }));
export type PullRequestRemoveWorktreeResponse = PullRequestResult<{ path: RepoPath }>;

export const PullRequestHeadRequest = z.object({
  repoPath: RepoPath,
  pullRequest: PullRequest,
});
export type PullRequestHeadRequest = z.infer<typeof PullRequestHeadRequest>;

export const PullRequestHistoryFailure = z.discriminatedUnion("code", [
  z.object({ code: z.literal("writeFailed") }),
  z.object({ code: z.literal("unexpected") }),
]);
export type PullRequestHistoryFailure = z.infer<typeof PullRequestHistoryFailure>;

export const PullRequestHistoryResponse = z.discriminatedUnion("ok", [
  z.object({
    ok: z.literal(true),
    path: RepoPath,
    conversation: z.enum(["read", "unavailable"]),
  }),
  z.object({ ok: z.literal(false), failure: PullRequestHistoryFailure }),
]);
export type PullRequestHistoryResponse = z.infer<typeof PullRequestHistoryResponse>;
