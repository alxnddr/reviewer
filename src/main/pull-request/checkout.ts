import { rm, stat } from "node:fs/promises";
import { join } from "node:path";
import type { GitFailure, RepoInfo } from "../../shared/git";
import {
  isPullRequestRepo,
  parseGitHubRemote,
  pullRequestCloneUrl,
  sshAliasOf,
  type PullRequest,
} from "../../shared/pull-request";
import type {
  BaseSuggestion,
  PullRequestCheckout,
  PullRequestFailure,
  PullRequestLocateResponse,
  PullRequestResult,
  RemoteName,
} from "../../shared/pull-request-ipc";
import type { SshHosts } from "../../shared/node/ssh-host";
import { listBranches, listRemotes, remoteDefaultBranch } from "../git/ops";
import { clonePartial } from "../git/remote";
import type { GitRunner } from "../git/runner";
import { pathExists } from "../paths";
import type { CheckoutMemory } from "./checkouts";
import { repositoryOf } from "./worktrees";

export type PullRequestDeps = {
  runner: GitRunner;
  knownRepoPaths: () => Promise<readonly string[]>;
  openRepoPaths: () => readonly string[];
  checkouts: CheckoutMemory;
  worktreesRoot: () => Promise<string>;
  sshHosts: (aliases: readonly string[]) => Promise<SshHosts>;
};

type MatchDeps = Pick<PullRequestDeps, "runner" | "sshHosts">;

export function fromGit(failure: GitFailure): PullRequestFailure {
  return failure.code === "cancelled" ? { code: "cancelled" } : { code: "git", failure };
}

export function gitFailed<T>(failure: GitFailure): PullRequestResult<T> {
  return { ok: false, failure: fromGit(failure) };
}

export function failed<T>(failure: PullRequestFailure): PullRequestResult<T> {
  return { ok: false, failure };
}

const REMOTE_RANK = new Map([
  ["origin", 0],
  ["upstream", 1],
]);

function remoteRank(name: string): number {
  return REMOTE_RANK.get(name) ?? REMOTE_RANK.size;
}

type MatchedCheckout = { repo: RepoInfo; remotes: [RemoteName, ...RemoteName[]] };

async function matchIn(
  deps: MatchDeps,
  repo: RepoInfo,
  pr: PullRequest,
): Promise<PullRequestResult<MatchedCheckout>> {
  const remotes = await listRemotes(deps.runner, repo.path);
  if (!remotes.ok) {
    return gitFailed(remotes.failure);
  }
  const urls = remotes.value.flatMap((remote) => remote.urls);
  const hosts = await deps.sshHosts(urls.flatMap((url) => sshAliasOf(url) ?? []));
  const names = remotes.value
    .filter((remote) =>
      remote.urls.some((url) => {
        const parsed = parseGitHubRemote(url, hosts);
        return parsed.ok && isPullRequestRepo(pr, parsed.repo);
      }),
    )
    .map((remote) => remote.name)
    .toSorted((a, b) => remoteRank(a) - remoteRank(b) || a.localeCompare(b));
  const [first, ...rest] = names;
  return first === undefined
    ? failed({ code: "noMatchingRemote", repo: repo.path })
    : { ok: true, value: { repo, remotes: [first, ...rest] } };
}

export async function checkoutAt(
  deps: MatchDeps,
  pr: PullRequest,
  path: string,
): Promise<PullRequestResult<MatchedCheckout>> {
  const repo = await repositoryOf(deps.runner, path);
  return repo.ok ? matchIn(deps, repo.value, pr) : gitFailed(repo.failure);
}

async function suggestBase(
  runner: GitRunner,
  checkout: PullRequestCheckout,
): Promise<BaseSuggestion | null> {
  const remoteHead = await remoteDefaultBranch(runner, checkout.repo.path, checkout.remote);
  if (remoteHead.ok && remoteHead.value !== null) {
    return { name: remoteHead.value, from: "remoteHead" };
  }
  const local = await listBranches(runner, checkout.repo.path);
  return local.ok && local.value.defaultBranch !== null
    ? { name: local.value.defaultBranch, from: "localDefault" }
    : null;
}

async function found(
  runner: GitRunner,
  matched: MatchedCheckout,
): Promise<PullRequestLocateResponse> {
  const checkout: PullRequestCheckout = { repo: matched.repo, remote: matched.remotes[0] };
  return {
    ok: true,
    value: { kind: "found", checkout, base: await suggestBase(runner, checkout) },
  };
}

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

async function memoryIsWrong(failure: PullRequestFailure, remembered: string): Promise<boolean> {
  if (failure.code === "noMatchingRemote") {
    return true;
  }
  return (
    failure.code === "git" && failure.failure.code === "notARepo" && (await isDirectory(remembered))
  );
}

export async function locateCheckout(
  deps: PullRequestDeps,
  pr: PullRequest,
): Promise<PullRequestLocateResponse> {
  const remembered = deps.checkouts.get(pr);
  if (remembered !== null) {
    const checkout = await checkoutAt(deps, pr, remembered);
    if (checkout.ok) {
      return found(deps.runner, checkout.value);
    }
    if (await memoryIsWrong(checkout.failure, remembered)) {
      deps.checkouts.forget(pr);
    }
  }

  const tried = new Set<string>();
  for (const path of await deps.knownRepoPaths()) {
    const repo = await repositoryOf(deps.runner, path);
    if (!repo.ok || tried.has(repo.value.path)) {
      continue;
    }
    tried.add(repo.value.path);
    const matched = await matchIn(deps, repo.value, pr);
    if (matched.ok) {
      return found(deps.runner, matched.value);
    }
  }
  return { ok: true, value: { kind: "notFound" } };
}

export async function adoptCheckout(
  deps: PullRequestDeps,
  pr: PullRequest,
  picked: string,
): Promise<PullRequestLocateResponse> {
  const checkout = await checkoutAt(deps, pr, picked);
  if (!checkout.ok) {
    return checkout;
  }
  deps.checkouts.remember(pr, checkout.value.repo.path);
  return found(deps.runner, checkout.value);
}

function cloneTarget(parentDir: string, pr: PullRequest): string {
  return join(parentDir, pr.repo);
}

export function cloneQueueKey(parentDir: string, pr: PullRequest): string {
  return `clone:${cloneTarget(parentDir, pr).toLowerCase()}`;
}

export async function cloneCheckout(
  deps: PullRequestDeps,
  pr: PullRequest,
  parentDir: string,
  signal?: AbortSignal,
): Promise<PullRequestLocateResponse> {
  const target = cloneTarget(parentDir, pr);
  if (await pathExists(target)) {
    return failed({ code: "cloneTargetExists", path: target });
  }
  const cloned = await clonePartial(deps.runner, {
    parentDir,
    url: pullRequestCloneUrl(pr),
    name: pr.repo,
    ...(signal === undefined ? {} : { signal }),
  });
  if (!cloned.ok) {
    await rm(target, { recursive: true, force: true }).catch((error: unknown) => {
      console.error(`A failed clone's directory could not be removed: ${target}`, error);
    });
    return gitFailed(cloned.failure);
  }
  return adoptCheckout(deps, pr, cloned.value.path);
}
