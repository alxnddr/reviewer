import * as z from "zod";
import { ArchivedAt } from "./archive";
import { BranchName, CommitSha, GitFailure, RepoPath } from "./git";

export const ProjectFolders = z.array(RepoPath);
export type ProjectFolders = z.infer<typeof ProjectFolders>;

export const ProjectFoldersChooseResponse = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), folders: ProjectFolders }),
  z.object({ ok: z.literal(false), code: z.literal("cancelled") }),
]);
export type ProjectFoldersChooseResponse = z.infer<typeof ProjectFoldersChooseResponse>;

export const ProjectFolderRemoveRequest = z.object({ path: RepoPath });
export type ProjectFolderRemoveRequest = z.infer<typeof ProjectFolderRemoveRequest>;

export const LocalBranchesRequest = z.object({ force: z.boolean() });
export type LocalBranchesRequest = z.infer<typeof LocalBranchesRequest>;

export const LocalRepo = z.object({
  path: RepoPath,
  name: z.string().min(1),
  defaultBranch: BranchName.nullable(),
  base: BranchName.nullable(),
  worktrees: z.array(z.string()),
});
export type LocalRepo = z.infer<typeof LocalRepo>;

export const LocalBranch = z.object({
  repo: RepoPath,
  name: BranchName,
  tip: CommitSha,
  committedAt: z.iso.datetime({ offset: true }),
  ahead: z.int().positive(),
  checkedOutAt: z.string().nullable(),
  appWorktree: z.string(),
  archivedAt: ArchivedAt.optional(),
});
export type LocalBranch = z.infer<typeof LocalBranch>;

export const LocalBranchesResponse = z.object({
  repos: z.array(LocalRepo),
  branches: z.array(LocalBranch),
  unreadable: z.array(RepoPath),
  scannedAt: z.iso.datetime({ offset: true }),
});
export type LocalBranchesResponse = z.infer<typeof LocalBranchesResponse>;

export const LocalPrepareRequest = z.object({ repo: RepoPath, branch: BranchName });
export type LocalPrepareRequest = z.infer<typeof LocalPrepareRequest>;

export const LocalPrepareFailure = z.discriminatedUnion("code", [
  z.object({ code: z.literal("notScanned") }),
  z.object({ code: z.literal("noSuchBranch") }),
  z.object({ code: z.literal("noDefaultBranch") }),
  z.object({ code: z.literal("worktreeLocked"), path: z.string(), reason: z.string() }),
  z.object({ code: z.literal("worktreeOnBranch"), path: z.string(), branch: z.string() }),
  z.object({
    code: z.literal("worktreeDirty"),
    path: z.string(),
    reason: z.enum(["uncommitted", "commits"]),
  }),
  z.object({ code: z.literal("worktreePathTaken"), path: z.string() }),
  z.object({ code: z.literal("git"), failure: GitFailure }),
]);
export type LocalPrepareFailure = z.infer<typeof LocalPrepareFailure>;

export const PreparedLocalBranch = z.object({
  checkout: RepoPath,
  head: CommitSha,
  base: BranchName,
  history: z.string().nullable(),
});
export type PreparedLocalBranch = z.infer<typeof PreparedLocalBranch>;

export const LocalPrepareResponse = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), value: PreparedLocalBranch }),
  z.object({ ok: z.literal(false), failure: LocalPrepareFailure }),
]);
export type LocalPrepareResponse = z.infer<typeof LocalPrepareResponse>;

export function localBranchKey(repo: string, branch: string): string {
  return `branch:${repo}#${branch}`;
}
