import { CommitSha, type GitResult } from "../../shared/git";
import { done, failure, mapRunFailure, runGit, runRemoteGit } from "./failure";
import { REMOTE_TIMEOUT_MS } from "./remote";
import { UNTRUSTED_TREE_CONFIG, type GitRunner } from "./runner";

export type WorktreeEntry = {
  path: string;
  head: CommitSha | null;
  branch: string | null;
  main: boolean;
  bare: boolean;
  prunable: boolean;
  locked: string | null;
};

function lockReason(lines: readonly string[]): string | null {
  const line = lines.find((candidate) => candidate === "locked" || candidate.startsWith("locked "));
  return line === undefined ? null : line.slice("locked".length).trim();
}

function worktreeEntry(record: string, main: boolean): WorktreeEntry | null {
  const lines = record.split("\0").filter((line) => line.length > 0);
  const path = lines.find((line) => line.startsWith("worktree "))?.slice("worktree ".length);
  if (path === undefined) {
    return null;
  }
  const head = CommitSha.safeParse(lines.find((line) => line.startsWith("HEAD "))?.slice(5));
  const branch = lines.find((line) => line.startsWith("branch "))?.slice("branch ".length);
  return {
    path,
    head: head.success ? head.data : null,
    branch: branch === undefined ? null : branch.replace(/^refs\/heads\//u, ""),
    main,
    bare: lines.includes("bare"),
    prunable: lines.some((line) => line === "prunable" || line.startsWith("prunable ")),
    locked: lockReason(lines),
  };
}

export async function listWorktrees(
  runner: GitRunner,
  repoPath: string,
): Promise<GitResult<WorktreeEntry[]>> {
  const result = await runGit(runner, {
    cwd: repoPath,
    subcommand: "worktree",
    args: ["list", "--porcelain", "-z"],
  });
  if (!result.ok) return result;
  const entries: WorktreeEntry[] = [];
  for (const record of result.value.split("\0\0")) {
    const entry = worktreeEntry(record, entries.length === 0);
    if (entry !== null) {
      entries.push(entry);
    }
  }
  return { ok: true, value: entries };
}

export async function updateRef(
  runner: GitRunner,
  repoPath: string,
  ref: string,
  sha: CommitSha,
): Promise<GitResult<void>> {
  return done(await runGit(runner, { cwd: repoPath, subcommand: "update-ref", args: [ref, sha] }));
}

export async function deleteRef(
  runner: GitRunner,
  repoPath: string,
  ref: string,
): Promise<GitResult<void>> {
  return done(await runGit(runner, { cwd: repoPath, subcommand: "update-ref", args: ["-d", ref] }));
}

export async function hasUncommittedChanges(
  runner: GitRunner,
  worktreePath: string,
): Promise<GitResult<boolean>> {
  const result = await runGit(runner, {
    cwd: worktreePath,
    config: UNTRUSTED_TREE_CONFIG,
    subcommand: "status",
    args: ["--porcelain", "-z", "--untracked-files=normal"],
  });
  return result.ok ? { ok: true, value: result.value.length > 0 } : result;
}

export async function hasUnreachableCommits(
  runner: GitRunner,
  worktreePath: string,
  safeRefsGlob: string,
): Promise<GitResult<boolean>> {
  const result = await runGit(runner, {
    cwd: worktreePath,
    subcommand: "rev-list",
    args: ["-1", "HEAD", "--not", "--branches", "--tags", "--remotes", `--glob=${safeRefsGlob}`],
  });
  return result.ok ? { ok: true, value: result.value.trim().length > 0 } : result;
}

export function addDetachedWorktree(
  runner: GitRunner,
  repoPath: string,
  path: string,
  ref: string,
): Promise<GitResult<void>> {
  return runRemoteGit(
    runner,
    {
      cwd: repoPath,
      config: UNTRUSTED_TREE_CONFIG,
      subcommand: "worktree",
      args: ["add", "--quiet", "--detach", path, ref],
      timeoutMs: REMOTE_TIMEOUT_MS,
      detached: true,
    },
    "local",
  );
}

export function switchDetached(
  runner: GitRunner,
  worktreePath: string,
  ref: string,
): Promise<GitResult<void>> {
  return runRemoteGit(
    runner,
    {
      cwd: worktreePath,
      config: UNTRUSTED_TREE_CONFIG,
      subcommand: "switch",
      args: ["--quiet", "--detach", ref],
      timeoutMs: REMOTE_TIMEOUT_MS,
      detached: true,
    },
    "local",
  );
}

export async function removeWorktree(
  runner: GitRunner,
  repoPath: string,
  path: string,
): Promise<GitResult<"removed" | "dirty">> {
  const result = await runner.run({
    cwd: repoPath,
    config: UNTRUSTED_TREE_CONFIG,
    subcommand: "worktree",
    args: ["remove", path],
  });
  if (result.ok) return { ok: true, value: "removed" };
  if (
    result.failure.code === "exited" &&
    /contains modified or untracked files/iu.test(result.failure.stderr)
  ) {
    return { ok: true, value: "dirty" };
  }
  return failure(mapRunFailure(result.failure, repoPath));
}
