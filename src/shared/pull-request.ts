import * as z from "zod";

export const GITHUB_HOST = "github.com";

const MAX_NAME_LENGTH = 100;

export const GitHubOwner = z
  .string()
  .max(MAX_NAME_LENGTH)
  .regex(/^[A-Za-z0-9](?:[A-Za-z0-9_-]*[A-Za-z0-9])?$/u, {
    error: "Not a GitHub owner name (letters, digits, - and _)",
  });

const GitHubRepoName = z
  .string()
  .max(MAX_NAME_LENGTH)
  .regex(/^[A-Za-z0-9._-]+$/u, { error: "Not a GitHub repository name (letters, digits, . - _)" })
  .refine((name) => name !== "." && name !== "..", {
    error: "Not a GitHub repository name",
  });

const PullRequestNumber = z.int().positive();

export const GitHubRepo = z.object({ owner: GitHubOwner, repo: GitHubRepoName });
export type GitHubRepo = z.infer<typeof GitHubRepo>;

export const GitHubPullRequest = GitHubRepo.extend({
  host: z.literal(GITHUB_HOST),
  number: PullRequestNumber,
});
export type GitHubPullRequest = z.infer<typeof GitHubPullRequest>;

export const PullRequest = z.discriminatedUnion("host", [GitHubPullRequest]);
export type PullRequest = z.infer<typeof PullRequest>;

export function pullRequestUrl(pr: PullRequest): string {
  switch (pr.host) {
    case "github.com":
      return `https://${GITHUB_HOST}/${pr.owner}/${pr.repo}/pull/${pr.number}`;
  }
}

export function pullRequestLabel(pr: PullRequest): string {
  switch (pr.host) {
    case "github.com":
      return `${pr.owner}/${pr.repo}#${pr.number}`;
  }
}

export type PullRequestArg =
  | { kind: "pullRequest"; pullRequest: PullRequest }
  | { kind: "number"; number: number };

export type PullRequestParseFailure = "notGitHub" | "unparseable";

type PullRequestArgResult =
  | { ok: true; arg: PullRequestArg }
  | { ok: false; reason: PullRequestParseFailure };

type GitHubRemoteResult =
  | { ok: true; repo: GitHubRepo }
  | { ok: false; reason: PullRequestParseFailure };

const GITHUB_REMOTE_HOSTS = new Set([GITHUB_HOST, `www.${GITHUB_HOST}`, `ssh.${GITHUB_HOST}`]);

const URL_FORM =
  /^(?<scheme>[A-Za-z][A-Za-z0-9+.-]*):\/\/(?:[^/]*@)?(?<host>[^/:?#@]+)(?<port>:\d*)?(?<path>\/[^?#]*)?(?:[?#].*)?$/u;

const URL_TOKEN = /([A-Za-z][A-Za-z0-9+.-]*:\/\/)([^\s'"<>]*)/gu;

const AUTHORITY_PORT = /^[^:]*(?::\d*)?$/u;

function redactToken(rest: string): string {
  const slash = rest.indexOf("/");
  const authority = slash === -1 ? rest : rest.slice(0, slash);
  const inAuthority = authority.lastIndexOf("@");
  if (inAuthority !== -1) {
    return rest.slice(inAuthority + 1);
  }
  // Over-redacts on purpose: everything up to the last @ before the path is userinfo.
  const last = rest.lastIndexOf("@");
  return last !== -1 && !AUTHORITY_PORT.test(authority) ? rest.slice(last + 1) : rest;
}

export function redactUrlCredentials(text: string): string {
  return text.replaceAll(
    URL_TOKEN,
    (_match, scheme: string, rest: string) => `${scheme}${redactToken(rest)}`,
  );
}

const SCP_FORM = /^(?:[^@/]+@)?(?<host>[^:/]+):(?<path>.+)$/u;

const SLUG_FORM = /^(?<owner>[^/\s#]+)\/(?<repo>[^/\s#]+)#(?<number>\d+)$/u;

const NUMBER_FORM = /^#?(?<number>\d+)$/u;

const SCHEMELESS_GITHUB = /^(?:www\.)?github\.com\//iu;

const PULL_REQUEST_TABS = new Set(["files", "changes", "commits", "checks"]);

const COMMIT_SEGMENT = /^[0-9a-f]{7,64}(?:\.\.[0-9a-f]{7,64})?$/u;

function withoutGitSuffix(repo: string | undefined): string | undefined {
  return repo?.replace(/\.git$/u, "");
}

export function parsePullRequestArg(text: string): PullRequestArgResult {
  const trimmed = text.trim();
  const value = SCHEMELESS_GITHUB.test(trimmed) ? `https://${trimmed}` : trimmed;

  const number = NUMBER_FORM.exec(value)?.groups?.["number"];
  if (number !== undefined) {
    const parsed = PullRequestNumber.safeParse(Number(number));
    return parsed.success
      ? { ok: true, arg: { kind: "number", number: parsed.data } }
      : { ok: false, reason: "unparseable" };
  }

  const slug = SLUG_FORM.exec(value)?.groups;
  if (slug !== undefined) {
    return githubPullRequest(slug["owner"], withoutGitSuffix(slug["repo"]), slug["number"]);
  }

  const url = URL_FORM.exec(value)?.groups;
  return url === undefined ? { ok: false, reason: "unparseable" } : pullRequestOfUrl(url);
}

function pullRequestOfUrl(url: Record<string, string | undefined>): PullRequestArgResult {
  const scheme = (url["scheme"] ?? "").toLowerCase();
  const host = (url["host"] ?? "").toLowerCase();
  if (host !== GITHUB_HOST && host !== `www.${GITHUB_HOST}`) {
    return { ok: false, reason: "notGitHub" };
  }
  if ((scheme !== "https" && scheme !== "http") || url["port"] !== undefined) {
    return { ok: false, reason: "unparseable" };
  }
  const parts = pullRequestPath(url["path"] ?? "");
  return parts === null
    ? { ok: false, reason: "unparseable" }
    : githubPullRequest(parts.owner, withoutGitSuffix(parts.repo), parts.number);
}

type PullRequestPath = { owner: string | undefined; repo: string | undefined; number: string };

function pullRequestPath(path: string): PullRequestPath | null {
  const segments = (path.endsWith("/") ? path.slice(0, -1) : path).split("/");
  const [root, owner, repo, pull, number, tab, commit, ...rest] = segments;
  if (root !== "" || pull !== "pull" || number === undefined || !/^\d+$/u.test(number)) {
    return null;
  }
  if (tab !== undefined && !PULL_REQUEST_TABS.has(tab)) {
    return null;
  }
  if (commit !== undefined && !COMMIT_SEGMENT.test(commit)) {
    return null;
  }
  return rest.length === 0 ? { owner, repo, number } : null;
}

function githubPullRequest(
  owner: string | undefined,
  repo: string | undefined,
  number: string | undefined,
): PullRequestArgResult {
  const parsed = GitHubPullRequest.safeParse({
    host: GITHUB_HOST,
    owner,
    repo,
    number: number === undefined ? undefined : Number(number),
  });
  return parsed.success
    ? { ok: true, arg: { kind: "pullRequest", pullRequest: parsed.data } }
    : { ok: false, reason: "unparseable" };
}

const SSH_SCHEMES = new Set(["ssh", "git+ssh", "ssh+git"]);

type RemoteParts = { host: string; path: string; ssh: boolean };

function remoteParts(remote: string): RemoteParts | null {
  const value = remote.trim();
  const url = URL_FORM.exec(value)?.groups;
  if (url !== undefined) {
    return {
      host: url["host"] ?? "",
      path: url["path"] ?? "",
      ssh: SSH_SCHEMES.has((url["scheme"] ?? "").toLowerCase()),
    };
  }
  const scp = value.includes("://") ? undefined : SCP_FORM.exec(value)?.groups;
  return scp === undefined ? null : { host: scp["host"] ?? "", path: scp["path"] ?? "", ssh: true };
}

export function sshAliasOf(remote: string): string | null {
  const parts = remoteParts(remote);
  return parts !== null && parts.ssh && !GITHUB_REMOTE_HOSTS.has(parts.host.toLowerCase())
    ? parts.host
    : null;
}

export function parseGitHubRemote(
  remote: string,
  hosts: ReadonlyMap<string, string> = new Map(),
): GitHubRemoteResult {
  const parts = remoteParts(remote);
  if (parts === null) {
    return { ok: false, reason: "notGitHub" };
  }
  const host = parts.ssh ? (hosts.get(parts.host) ?? parts.host) : parts.host;
  if (!GITHUB_REMOTE_HOSTS.has(host.toLowerCase())) {
    return { ok: false, reason: "notGitHub" };
  }
  const segments = parts.path.replaceAll(/^\/+|\/+$/gu, "").split("/");
  if (segments.length !== 2) {
    return { ok: false, reason: "unparseable" };
  }
  const parsed = GitHubRepo.safeParse({ owner: segments[0], repo: withoutGitSuffix(segments[1]) });
  return parsed.success ? { ok: true, repo: parsed.data } : { ok: false, reason: "unparseable" };
}

export function githubPullRequestOf(repo: GitHubRepo, number: number): PullRequest {
  return { host: GITHUB_HOST, owner: repo.owner, repo: repo.repo, number };
}

// Lowercased (GitHub names are case-insensitive) and '.' as %2e: .github, x.lock and a..b are repo names git refuses as ref components.
function refComponent(name: string): string {
  return name.toLowerCase().replaceAll(".", "%2e");
}

export function pullRequestRef(pr: PullRequest): string {
  return `refs/rvw/pr/${refPath(pr)}`;
}

export function placedWorktreeRef(pr: PullRequest): string {
  return `refs/rvw/placed/${refPath(pr)}`;
}

function refPath(pr: PullRequest): string {
  switch (pr.host) {
    case "github.com":
      return `${refComponent(pr.owner)}/${refComponent(pr.repo)}/${pr.number}`;
  }
}

export const PULL_REQUEST_REF_NAMESPACE = "refs/rvw";

export function pullRequestCloneUrl(pr: PullRequest): string {
  switch (pr.host) {
    case "github.com":
      return `https://${GITHUB_HOST}/${pr.owner}/${pr.repo}.git`;
  }
}

export function isPullRequestRepo(pr: PullRequest, remote: GitHubRepo): boolean {
  switch (pr.host) {
    case "github.com":
      return (
        pr.owner.toLowerCase() === remote.owner.toLowerCase() &&
        pr.repo.toLowerCase() === remote.repo.toLowerCase()
      );
  }
}

export function samePullRequest(a: PullRequest, b: PullRequest): boolean {
  return a.number === b.number && isPullRequestRepo(a, b);
}

const PullRequestKey = z.string().brand<"PullRequestKey">();
export type PullRequestKey = z.infer<typeof PullRequestKey>;

export function pullRequestKey(pr: PullRequest): PullRequestKey {
  return PullRequestKey.parse(pullRequestUrl(pr).toLowerCase());
}
