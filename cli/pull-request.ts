import {
  githubPullRequestOf,
  parseGitHubRemote,
  parsePullRequestArg,
  redactUrlCredentials,
  sshAliasOf,
  type PullRequest,
  type PullRequestArg,
} from "../src/shared/pull-request";
import { resolveSshHostsSync } from "../src/shared/node/ssh-host";
import { assertNever } from "../src/shared/assert";
import { git } from "./git";
import type { CliError } from "./errors";

const SPELLINGS = "its URL (https://github.com/owner/repo/pull/123), owner/repo#123, or its number";

export type PullRequestArgRead =
  | { readonly ok: true; readonly arg: PullRequestArg }
  | { readonly ok: false; readonly error: CliError };

export type PullRequestResolution =
  | { readonly ok: true; readonly pr: PullRequest }
  | { readonly ok: false; readonly error: CliError };

export function readPullRequestArg(text: string): PullRequestArgRead {
  const parsed = parsePullRequestArg(text);
  if (parsed.ok) {
    return parsed;
  }
  const shown = redactUrlCredentials(text);
  switch (parsed.reason) {
    case "notGitHub":
      return badPullRequest(
        `--pr ${shown} is not a github.com pull request: only github.com is supported`,
      );
    case "unparseable":
      return badPullRequest(`--pr ${shown} names no pull request: pass ${SPELLINGS}`);
    default:
      return assertNever(parsed.reason);
  }
}

export function resolvePullRequest(
  env: NodeJS.ProcessEnv,
  repoPath: string,
  arg: PullRequestArg,
): PullRequestResolution {
  switch (arg.kind) {
    case "pullRequest":
      return { ok: true, pr: arg.pullRequest };
    case "number":
      return completeFromOrigin(env, repoPath, arg.number);
    default:
      return assertNever(arg);
  }
}

function completeFromOrigin(
  env: NodeJS.ProcessEnv,
  repoPath: string,
  number: number,
): PullRequestResolution {
  const fullForm = `pass the pull request's URL or owner/repo#${number}`;
  // remote get-url applies insteadOf; an ssh host alias is ssh's to resolve.
  const remote = git(env, repoPath, { subcommand: "remote", args: ["get-url", "origin"] });
  if (!remote.ok) {
    return badPullRequest(
      `--pr ${number} takes its repository from the origin remote, which ${repoPath} cannot answer (${remote.message}): ${fullForm}`,
    );
  }
  const url = remote.stdout.trim();
  const alias = sshAliasOf(url);
  const parsed = parseGitHubRemote(
    url,
    alias === null ? undefined : resolveSshHostsSync(env, [alias]),
  );
  if (parsed.ok) {
    return { ok: true, pr: githubPullRequestOf(parsed.repo, number) };
  }
  switch (parsed.reason) {
    case "notGitHub":
      return badPullRequest(
        `--pr ${number}: origin is ${redactUrlCredentials(url)}, not a github.com repository, and only github.com is supported — if this checkout mirrors one, ${fullForm}`,
      );
    case "unparseable":
      return badPullRequest(
        `--pr ${number}: origin is ${redactUrlCredentials(url)}, which names no github.com owner/repo: ${fullForm}`,
      );
    default:
      return assertNever(parsed.reason);
  }
}

function badPullRequest(message: string): { readonly ok: false; readonly error: CliError } {
  return { ok: false, error: { code: "badPullRequest", message } };
}
