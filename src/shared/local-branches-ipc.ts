import * as z from "zod";
import { BranchName, CommitSha, RepoPath } from "./git";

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
  worktrees: z.array(z.string()),
});
export type LocalRepo = z.infer<typeof LocalRepo>;

/** A branch the reader is working on: not the default branch, committed to lately, ahead of the
 * default branch, its tip written by the repository's `user.email` when one is set. `checkedOutAt`
 * is the working tree that has it checked out, or null. */
export const LocalBranch = z.object({
  repo: RepoPath,
  name: BranchName,
  tip: CommitSha,
  committedAt: z.iso.datetime({ offset: true }),
  ahead: z.int().positive(),
  checkedOutAt: z.string().nullable(),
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

/** The one key a branch is known by across main and the window. */
export function localBranchKey(repo: string, branch: string): string {
  return `branch:${repo}#${branch}`;
}
