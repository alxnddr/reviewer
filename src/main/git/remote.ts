import { join } from "node:path";
import type { BranchName, GitResult, RepoInfo } from "../../shared/git";
import { runRemoteGit } from "./failure";
import { validateRepo } from "./ops";
import { UNTRUSTED_TREE_CONFIG, type GitRunner } from "./runner";

export const REMOTE_TIMEOUT_MS = 10 * 60 * 1000;

const CLONE_TIMEOUT_MS = 30 * 60 * 1000;

export type FetchRequest = {
  repoPath: string;
  remote: BranchName;
  refspecs: readonly string[];
  signal?: AbortSignal;
};

export type CloneRequest = {
  parentDir: string;
  url: string;
  name: string;
  signal?: AbortSignal;
};

export function fetchRefspecs(runner: GitRunner, request: FetchRequest): Promise<GitResult<void>> {
  const { signal } = request;
  return runRemoteGit(runner, {
    cwd: request.repoPath,
    config: UNTRUSTED_TREE_CONFIG,
    subcommand: "fetch",
    args: [
      "--quiet",
      "--no-tags",
      "--no-write-fetch-head",
      "--no-recurse-submodules",
      // Stops a mirror-style configured refspec moving the reader's branches.
      "--refmap=",
      request.remote,
      ...request.refspecs,
    ],
    timeoutMs: REMOTE_TIMEOUT_MS,
    detached: true,
    ...(signal === undefined ? {} : { signal }),
  });
}

export async function clonePartial(
  runner: GitRunner,
  request: CloneRequest,
): Promise<GitResult<RepoInfo>> {
  const { parentDir, name, signal } = request;
  const cloned = await runRemoteGit(runner, {
    cwd: parentDir,
    config: UNTRUSTED_TREE_CONFIG,
    subcommand: "clone",
    args: ["--quiet", "--filter=blob:none", "--", request.url, name],
    timeoutMs: CLONE_TIMEOUT_MS,
    detached: true,
    ...(signal === undefined ? {} : { signal }),
  });
  return cloned.ok ? validateRepo(runner, join(parentDir, name)) : cloned;
}
