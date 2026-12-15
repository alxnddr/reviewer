import * as z from "zod";
import { ArchivedAt } from "./archive";
import { BranchName, CommitSha, GitFailure, RepoPath } from "./git";

// The reader's own branches, as main finds them under the projects folders it keeps
// (`main/local-branches/`). The folders are chosen only in main's own dialog, so no row here
// carries a folder for main to keep: a window that could name one could have main run git, and
// later the reader's command, in a directory it chose.

/** The projects folders main keeps, in the order they were chosen. */
export const ProjectFolders = z.array(RepoPath);
export type ProjectFolders = z.infer<typeof ProjectFolders>;

export const ProjectFoldersChooseResponse = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), folders: ProjectFolders }),
  z.object({ ok: z.literal(false), code: z.literal("cancelled") }),
]);
export type ProjectFoldersChooseResponse = z.infer<typeof ProjectFoldersChooseResponse>;

/** A folder to stop scanning, as main listed it. */
export const ProjectFolderRemoveRequest = z.object({ path: RepoPath });
export type ProjectFolderRemoveRequest = z.infer<typeof ProjectFolderRemoveRequest>;

/** `force` asks past main's memo of the last scan. */
export const LocalBranchesRequest = z.object({ force: z.boolean() });
export type LocalBranchesRequest = z.infer<typeof LocalBranchesRequest>;

/** A repository found under a projects folder. `path` is its main working tree, links resolved;
 * `worktrees` every working tree git lists for it, the main one first, an app-made one included. */
export const LocalRepo = z.object({
  path: RepoPath,
  name: z.string().min(1),
  defaultBranch: BranchName.nullable(),
  /** What a branch is reviewed against: `origin/<default>` when the remote has it, since a local
   * default branch the reader never pulls would put upstream's commits in every review. */
  base: BranchName.nullable(),
  worktrees: z.array(z.string()),
});
export type LocalRepo = z.infer<typeof LocalRepo>;

/** A branch the reader is working on: not the default branch, committed to lately, ahead of the
 * default branch, its tip written by the repository's `user.email` when one is set. `checkedOutAt`
 * is the working tree that has it checked out, or null. `appWorktree` is where main's own worktree
 * of the branch goes, made or not: a review written there is a review of this branch. */
export const LocalBranch = z.object({
  repo: RepoPath,
  name: BranchName,
  tip: CommitSha,
  committedAt: z.iso.datetime({ offset: true }),
  ahead: z.int().positive(),
  checkedOutAt: z.string().nullable(),
  appWorktree: z.string(),
  /** When the reader archived it (`shared/archive.ts`), set by main on `local:branches`' rows;
   * absent when it is not archived. */
  archivedAt: ArchivedAt.optional(),
});
export type LocalBranch = z.infer<typeof LocalBranch>;

/** One scan. `branches` newest first. `unreadable` names the folders that could not be read
 * (gone, or not a folder); a repository git could not read is left out and logged. */
export const LocalBranchesResponse = z.object({
  repos: z.array(LocalRepo),
  branches: z.array(LocalBranch),
  unreadable: z.array(RepoPath),
  scannedAt: z.iso.datetime({ offset: true }),
});
export type LocalBranchesResponse = z.infer<typeof LocalBranchesResponse>;

/** A branch to review: a repository the last scan found, and a branch of it. */
export const LocalPrepareRequest = z.object({ repo: RepoPath, branch: BranchName });
export type LocalPrepareRequest = z.infer<typeof LocalPrepareRequest>;

/** Why a branch could not be made ready. `notScanned`: the repository is not one the scan found
 * under the projects folders. `noSuchBranch`: it has no such branch now. `noDefaultBranch`: it has
 * no branch to review against. The worktree codes are about main's own worktree of the branch,
 * made when the branch is checked out nowhere, as Review Pull Request…'s are about its own. */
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

/** A branch ready to review: the working tree it is checked out in (the reader's, or main's own
 * when it was checked out nowhere), its tip, the base to review against, and the history file
 * written for it, or null when it could not be written. */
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

/** The one key a branch is known by across main and the window. */
export function localBranchKey(repo: string, branch: string): string {
  return `branch:${repo}#${branch}`;
}
