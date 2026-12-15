import { spawnSync } from "node:child_process";
import {
  DIFF_CONFIG,
  MAX_PATCH_BYTES,
  gitArgv,
  hardenedGitEnv,
  rangeDiff,
  type GitInvocation,
} from "../src/shared/node/git-diff";
import { ReviewRef } from "../src/shared/git";
import type { ReviewArtifact } from "../src/shared/review";

type GitCapture = { ok: true; stdout: string } | { ok: false; message: string };

type PatchCapture = { ok: true; patch: string } | { ok: false; message: string };

const TIMEOUT_MS = 30_000;

export const CLI_GIT_SUBCOMMANDS = [
  "cat-file",
  "config",
  "diff",
  "ls-tree",
  "merge-base",
  "remote",
  "rev-parse",
  "symbolic-ref",
] as const;
export type CliGitSubcommand = (typeof CLI_GIT_SUBCOMMANDS)[number];

// config takes any key, credential.* included, so only a branch's merge ref is admitted.
const UPSTREAM_MERGE_KEY = /^branch\.[^\s]+\.merge$/u;

// A review path is a name: ":" or "*" in it must not be pathspec magic.
export const LITERAL_PATHSPECS = ["--literal-pathspecs"] as const;

export type CliGitInvocation =
  | GitInvocation<Exclude<CliGitSubcommand, "config" | "ls-tree">, typeof DIFF_CONFIG>
  | GitInvocation<"ls-tree", typeof LITERAL_PATHSPECS>
  | { readonly subcommand: "config"; readonly args: readonly ["--get", `branch.${string}.merge`] };

// Checked on the value as well as the type: a value typed any satisfies any type.
function admitted(invocation: CliGitInvocation): boolean {
  const subcommands: readonly string[] = CLI_GIT_SUBCOMMANDS;
  if (!subcommands.includes(invocation.subcommand)) {
    return false;
  }
  if (invocation.subcommand === "config") {
    const [get, key, ...more] = invocation.args;
    return get === "--get" && UPSTREAM_MERGE_KEY.test(key) && more.length === 0;
  }
  if (invocation.subcommand === "ls-tree") {
    return invocation.config === undefined || invocation.config === LITERAL_PATHSPECS;
  }
  return invocation.config === undefined || invocation.config === DIFF_CONFIG;
}

const GIT_BINARY = "git";

export function git(
  env: NodeJS.ProcessEnv,
  repo: string,
  invocation: CliGitInvocation,
): GitCapture {
  const args = gitArgv(invocation);
  if (!admitted(invocation)) {
    return { ok: false, message: `git ${invocation.subcommand} is not a command rvw runs` };
  }
  const result = spawnSync(GIT_BINARY, ["-C", repo, ...args], {
    encoding: "utf8",
    env: hardenedGitEnv(env),
    maxBuffer: MAX_PATCH_BYTES,
    timeout: TIMEOUT_MS,
  });
  const spawnErrorCode =
    result.error !== undefined && "code" in result.error ? result.error.code : undefined;
  if (spawnErrorCode === "ENOBUFS") {
    return {
      ok: false,
      message: `git ${args.join(" ")} produced more than ${MAX_PATCH_BYTES} bytes — narrow the range and re-run`,
    };
  }
  if (spawnErrorCode === "ETIMEDOUT") {
    return {
      ok: false,
      message: `git ${args.join(" ")} did not finish within ${TIMEOUT_MS / 1000}s — the repo may be on a stalled mount, or a hook or fsmonitor is holding it`,
    };
  }
  if (result.status !== 0) {
    const detail =
      (result.stderr ?? "").trim() || result.error?.message || `exit ${result.status ?? "signal"}`;
    return { ok: false, message: `git ${args.join(" ")} failed: ${detail}` };
  }
  return { ok: true, stdout: result.stdout };
}

export function capturePatch(
  env: NodeJS.ProcessEnv,
  repo: string,
  base: string,
  head: string,
): PatchCapture {
  if (!ReviewRef.safeParse(base).success) {
    return { ok: false, message: `base ${base} is not a valid ref (a branch name or full sha)` };
  }
  if (!ReviewRef.safeParse(head).success) {
    return { ok: false, message: `head ${head} is not a valid ref (a branch name or full sha)` };
  }
  const captured = git(env, repo, rangeDiff(base, head));
  return captured.ok ? { ok: true, patch: captured.stdout } : captured;
}

export function artifactDiff(env: NodeJS.ProcessEnv, artifact: ReviewArtifact): PatchCapture {
  if (artifact.patch !== undefined && artifact.patch.length > 0) {
    return { ok: true, patch: artifact.patch };
  }
  return capturePatch(env, artifact.repo, artifact.base, artifact.head);
}

export function reviewedDiff(
  env: NodeJS.ProcessEnv,
  artifact: ReviewArtifact,
  repo: string,
): { ok: true; patch: string; frozen: boolean } | { ok: false; message: string } {
  if (artifact.patch !== undefined && artifact.patch.length > 0) {
    return { ok: true, patch: artifact.patch, frozen: true };
  }
  const capture = capturePatch(env, repo, artifact.base, artifact.reviewedHead ?? artifact.head);
  return capture.ok ? { ok: true, patch: capture.patch, frozen: false } : capture;
}

type Toplevel = { ok: true; path: string } | { ok: false; message: string };

export function toplevel(env: NodeJS.ProcessEnv, dir: string): Toplevel {
  const found = git(env, dir, { subcommand: "rev-parse", args: ["--show-toplevel"] });
  return found.ok ? { ok: true, path: found.stdout.trim() } : found;
}

const SHORT_SHA_DIGITS = 12;

export function shortSha(sha: string): string {
  return sha.slice(0, SHORT_SHA_DIGITS);
}
