import { ANALYSIS_CACHE_KEY, parsePatch } from "../../shared/diff/patch";
import {
  anchorsOutsideDiff,
  remoteDiffIndex,
  type RemoteDiffIndex,
} from "../../shared/diff/remote-diff";
import type { CommitSha } from "../../shared/git";
import type {
  GitHubDiffCheck,
  GitHubDiffCheckRequest,
  GitHubResult,
} from "../../shared/github-ipc";
import { pullRequestLabel, type PullRequest } from "../../shared/pull-request";
import { authScope, type GitHubAuth, type GitHubClient } from "./client";
import { getComparisonDiff, type PullRequestReader } from "./rest";

const MAX_CACHED = 16;

export type DiffChecker = {
  check: (
    request: GitHubDiffCheckRequest,
    auth: GitHubAuth,
  ) => Promise<GitHubResult<GitHubDiffCheck>>;
  indexAt: (
    pr: PullRequest,
    head: CommitSha,
    baseSha: CommitSha,
    auth: GitHubAuth,
  ) => Promise<GitHubResult<RemoteDiffIndex>>;
};

function cacheKey(pr: PullRequest, head: string, baseSha: string, auth: GitHubAuth): string {
  return `${authScope(auth)}|${pullRequestLabel(pr).toLowerCase()}@${head}..${baseSha}`;
}

export function createDiffChecker(
  client: GitHubClient,
  readPullRequest: PullRequestReader,
): DiffChecker {
  const diffs = new Map<string, Promise<GitHubResult<RemoteDiffIndex>>>();

  const indexAt = (
    pr: PullRequest,
    head: CommitSha,
    baseSha: CommitSha,
    auth: GitHubAuth,
  ): Promise<GitHubResult<RemoteDiffIndex>> => {
    const key = cacheKey(pr, head, baseSha, auth);
    const cached = diffs.get(key);
    if (cached !== undefined) {
      diffs.delete(key);
      diffs.set(key, cached);
      return cached;
    }
    const pending: Promise<GitHubResult<RemoteDiffIndex>> = getComparisonDiff(
      client,
      { pr, baseSha, headSha: head },
      auth,
    ).then((diff) => {
      if (!diff.ok) {
        // Only this ask's own entry: an evicted-then-re-asked key holds a newer request.
        if (diffs.get(key) === pending) {
          diffs.delete(key);
        }
        return diff;
      }
      return { ok: true, value: remoteDiffIndex(parsePatch(diff.value, ANALYSIS_CACHE_KEY)) };
    });
    diffs.set(key, pending);
    for (const oldest of diffs.keys()) {
      if (diffs.size <= MAX_CACHED) {
        break;
      }
      diffs.delete(oldest);
    }
    return pending;
  };

  return {
    indexAt,
    check: async ({ pullRequest, reviewedHead, anchors, fresh }, auth) => {
      const info = await readPullRequest(pullRequest, { fresh: fresh === true, auth });
      if (!info.ok) {
        return info;
      }
      const { head, baseSha } = info.value;
      if (head !== reviewedHead) {
        return { ok: true, value: { kind: "moved", head } };
      }
      const index = await indexAt(pullRequest, head, baseSha, auth);
      if (!index.ok) {
        return index;
      }
      return {
        ok: true,
        value: {
          kind: "compared",
          head,
          outside: anchorsOutsideDiff(anchors, index.value.geometry),
        },
      };
    },
  };
}
