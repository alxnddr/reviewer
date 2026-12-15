import * as z from "zod";
import { BranchName, CommitSha } from "../../shared/git";
import {
  AvatarUrl,
  DISPLAY_NAME_MAX,
  PULL_REQUEST_BODY_MAX,
  TITLE_MAX,
  type GitHubComparison,
  type GitHubPullRequestInfo,
  type GitHubResult,
} from "../../shared/github-ipc";
import { pullRequestLabel, type PullRequest } from "../../shared/pull-request";
import { apiPath, authScope, getJson, type GitHubAuth, type GitHubClient } from "./client";

const PULL_REQUEST_MAX_BYTES = 2 * 1024 * 1024;
export const DIFF_MAX_BYTES = 16 * 1024 * 1024;

function pullRequestPath(pr: PullRequest): string {
  switch (pr.host) {
    case "github.com":
      return apiPath("repos", pr.owner, pr.repo, "pulls", pr.number);
  }
}

const RawBranchEnd = z.object({
  ref: z.string(),
  sha: CommitSha,
  label: z.string().nullish(),
});

const RawPullRequest = z.object({
  title: z.string(),
  state: z.enum(["open", "closed"]),
  merged: z.boolean().nullish(),
  merged_at: z.string().nullish(),
  closed_at: z.string().nullish(),
  draft: z.boolean().nullish(),
  user: z.object({ login: z.string(), avatar_url: z.unknown().optional() }).nullish(),
  body: z.string().nullish(),
  additions: z.int().nonnegative(),
  deletions: z.int().nonnegative(),
  changed_files: z.int().nonnegative(),
  base: RawBranchEnd.extend({ repo: z.object({ default_branch: z.string() }).nullish() }),
  head: RawBranchEnd.partial({ ref: true }),
});

function labelOwner(label: string | null | undefined): string | null {
  const at = label?.indexOf(":") ?? -1;
  return label === null || label === undefined || at <= 0 ? null : label.slice(0, at);
}

function shown(text: string | null | undefined): string | null {
  return text === null || text === undefined || text === "" || text.length > DISPLAY_NAME_MAX
    ? null
    : text;
}

function isoOrNull(text: string | null | undefined): string | null {
  const parsed = z.iso.datetime({ offset: true }).safeParse(text);
  return parsed.success ? parsed.data : null;
}

export type PullRequestSnapshot = GitHubPullRequestInfo & { baseSha: CommitSha };

export function wireInfo({
  baseSha: _baseSha,
  ...info
}: PullRequestSnapshot): GitHubPullRequestInfo {
  return info;
}

export async function getPullRequestInfo(
  client: GitHubClient,
  pr: PullRequest,
  auth: GitHubAuth,
): Promise<GitHubResult<PullRequestSnapshot>> {
  const raw = await getJson(
    client,
    { path: pullRequestPath(pr), auth, resource: "core", maxBytes: PULL_REQUEST_MAX_BYTES },
    RawPullRequest,
  );
  if (!raw.ok) {
    return raw;
  }
  const { title, state, merged, draft, base, head } = raw.value;
  const branch = BranchName.safeParse(base.ref);
  const mergedAt = isoOrNull(raw.value.merged_at);
  const avatar = AvatarUrl.safeParse(raw.value.user?.avatar_url);
  const headOwner = labelOwner(head.label);
  const baseOwner = labelOwner(base.label);
  return {
    ok: true,
    value: {
      title: title.slice(0, TITLE_MAX),
      // A merged pull request is closed with merged: true; GitHub's own page says Merged.
      state: merged === true || (raw.value.merged_at ?? null) !== null ? "merged" : state,
      draft: draft ?? false,
      base: branch.success ? branch.data : null,
      baseIsDefault: branch.success && base.repo?.default_branch === branch.data,
      head: head.sha,
      author: shown(raw.value.user?.login),
      ...(avatar.success ? { authorAvatar: avatar.data } : {}),
      headRef: shown(head.ref),
      // A fork is a head under another owner; without both labels it cannot be told.
      headOwner:
        headOwner !== null &&
        baseOwner !== null &&
        headOwner.toLowerCase() !== baseOwner.toLowerCase()
          ? shown(headOwner)
          : null,
      closedAt: isoOrNull(raw.value.closed_at),
      mergedAt,
      additions: raw.value.additions,
      deletions: raw.value.deletions,
      changedFiles: raw.value.changed_files,
      body: (raw.value.body ?? "").slice(0, PULL_REQUEST_BODY_MAX),
      baseSha: base.sha,
    },
  };
}

export const PULL_REQUEST_MEMO_MS = 60_000;

export type PullRequestReadOptions = { fresh?: boolean; auth: GitHubAuth };

export type PullRequestReader = (
  pr: PullRequest,
  options: PullRequestReadOptions,
) => Promise<GitHubResult<PullRequestSnapshot>>;

export function createPullRequestReader(
  client: GitHubClient,
  options: { now?: () => number; memoMs?: number } = {},
): PullRequestReader {
  const now = options.now ?? Date.now;
  const memoMs = options.memoMs ?? PULL_REQUEST_MEMO_MS;
  const answers = new Map<
    string,
    { at: number; answer: Promise<GitHubResult<PullRequestSnapshot>> }
  >();
  return (pr, read) => {
    const { auth } = read;
    const key = `${authScope(auth)}|${pullRequestLabel(pr).toLowerCase()}`;
    const kept = answers.get(key);
    if (read.fresh !== true && kept !== undefined && now() - kept.at < memoMs) {
      return kept.answer;
    }
    const answer = getPullRequestInfo(client, pr, auth).then((result) => {
      if (!result.ok && answers.get(key)?.answer === answer) {
        answers.delete(key);
      }
      return result;
    });
    answers.set(key, { at: now(), answer });
    for (const [other, entry] of answers) {
      if (now() - entry.at >= memoMs) {
        answers.delete(other);
      }
    }
    return answer;
  };
}

const COMPARE_MAX_BYTES = 4 * 1024 * 1024;

const RawComparison = z.object({
  status: z.enum(["ahead", "behind", "diverged", "identical"]),
  ahead_by: z.int().nonnegative(),
  behind_by: z.int().nonnegative(),
});

export async function getComparison(
  client: GitHubClient,
  pr: PullRequest,
  baseSha: CommitSha,
  headSha: CommitSha,
  auth: GitHubAuth,
): Promise<GitHubResult<GitHubComparison>> {
  const raw = await getJson(
    client,
    {
      path: comparePath(pr, baseSha, headSha),
      query: { per_page: "1" },
      auth,
      resource: "core",
      maxBytes: COMPARE_MAX_BYTES,
    },
    RawComparison,
  );
  return raw.ok
    ? {
        ok: true,
        value: {
          status: raw.value.status,
          aheadBy: raw.value.ahead_by,
          behindBy: raw.value.behind_by,
        },
      }
    : raw;
}

export function getComparisonDiff(
  client: GitHubClient,
  pr: PullRequest,
  baseSha: CommitSha,
  headSha: CommitSha,
  auth: GitHubAuth,
): Promise<GitHubResult<string>> {
  return client.send({
    path: comparePath(pr, baseSha, headSha),
    media: "diff",
    auth,
    resource: "core",
    maxBytes: DIFF_MAX_BYTES,
  });
}

function comparePath(pr: PullRequest, baseSha: CommitSha, headSha: CommitSha): string {
  switch (pr.host) {
    case "github.com":
      return apiPath("repos", pr.owner, pr.repo, "compare", `${baseSha}...${headSha}`);
  }
}
