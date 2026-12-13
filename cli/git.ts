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

// The one hardened git runner the CLI shares: `rvw range` resolution, `rvw diff`, `rvw emit`
// and `rvw check` all reach git through this module, so there is a single spawn posture and a
// single capture — not a forked one per verb. It returns a typed outcome rather than exiting:
// a command body owns the exit-code contract by setting `this.process.exitCode`, so the runner
// hands back success-or-message and lets the caller map a failure onto exit 2. The shell effect
// stays the command's; the runner is a thin adapter over `spawnSync`.

/** git stdout, or the reason the spawn could not produce it — the command maps a failure
 * onto exit 2 (shell-cannot-run). Never both, and never a thrown stack trace: every git
 * failure surfaces as an actionable message. */
export type GitCapture = { ok: true; stdout: string } | { ok: false; message: string };

/** The bytes of a range's diff — the one thing every anchor is judged against, so `diff`
 * prints exactly this and `emit`/`check` validate against exactly this. */
export type PatchCapture = { ok: true; patch: string } | { ok: false; message: string };

/** The deadline a single git child gets, the same 30s the app runner enforces
 * (`DEFAULT_TIMEOUT_MS` in src/main/git/runner.ts). Read-only operations on a healthy repo
 * finish in milliseconds; the ones that do not — a stalled network mount, an `fsmonitor`, a
 * hook waiting on something — would otherwise hang `rvw` forever with nothing on either
 * stream, which is the one failure an agent cannot act on. */
const TIMEOUT_MS = 30_000;

/** The git subcommands `rvw` runs, all of them reads of the local repository: resolving a range
 * and its refs (`rev-parse`, `symbolic-ref`, `merge-base`), the branch's upstream (`config`, held
 * to one key below), `--pr`'s origin URL (`remote`), the patch (`diff`), and a file at the
 * review's head for the references outside the diff (`ls-tree`, `cat-file`, `cli/head-files.ts`).
 * None reaches a remote or a credential helper, so no git `rvw` starts talks to GitHub or hands
 * one of its credentials back: `credential fill` would print the reader's stored GitHub password
 * or token — `gh`'s own, after `gh auth setup-git`. A new one is a compile error at its call until
 * it is added here, and a failure in `no-github-credentials.test.ts` until it is named there with
 * its reason. */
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

/** The one key `rvw` reads with `git config`: a branch's merge ref. `config` takes any key, and
 * `credential.<url>.username` or a helper's name is a key too. */
const UPSTREAM_MERGE_KEY = /^branch\.[^\s]+\.merge$/u;

/** The one global option `ls-tree` may carry: a path in a review is a name, so a `:` or a `*`
 * in it is a character and never pathspec magic (`cli/head-files.ts`). A constant compared by
 * identity, like `DIFF_CONFIG`, so no other prefix rides in on it. */
export const LITERAL_PATHSPECS = ["--literal-pathspecs"] as const;

/** One git command `rvw` may run: any of its subcommands but `config` and `ls-tree` with no
 * prefix or `DIFF_CONFIG`'s, `ls-tree` with no prefix or `LITERAL_PATHSPECS`, and `config` with
 * its arguments held to `--get branch.<name>.merge` (`UPSTREAM_MERGE_KEY` again at runtime). */
export type CliGitInvocation =
  | GitInvocation<Exclude<CliGitSubcommand, "config" | "ls-tree">, typeof DIFF_CONFIG>
  | GitInvocation<"ls-tree", typeof LITERAL_PATHSPECS>
  | { readonly subcommand: "config"; readonly args: readonly ["--get", `branch.${string}.merge`] };

/** Whether an invocation is one `rvw` may run, checked on the value rather than its type: a value
 * typed `any` satisfies any type. */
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

/** The binary every git `rvw` runs, found on the PATH of the environment it was handed. */
const GIT_BINARY = "git";

/** Run git in the target repo and return stdout, or a typed failure. The environment is the
 * caller's (`context.env` — the CLI reads no global here, so a suite proves the spawn posture
 * against an env it chose) and is hardened by `hardenedGitEnv` (src/shared/node/git-diff.ts)
 * before the child sees it — the same posture the app runner spawns with, so the two spawn
 * styles (this one's sync `spawnSync`, the app's async/streaming one) cannot drift on the part
 * that must not: prompts, optional locks, locale, and the `GIT_*` repo overrides that would
 * redirect the diff to a different repo than `--repo`. */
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
  // Neither overflowing the cap nor running past the deadline is a non-zero exit: both kill
  // the child and arrive as a spawn error, so they are named here rather than falling through
  // to the generic "git failed" with no exit code and no stderr to explain it.
  const spawnErrorCode =
    result.error !== undefined && "code" in result.error ? result.error.code : undefined;
  // A diff past the cap is an ENOBUFS error; name it precisely so "narrow the range" is
  // the actionable thing the caller is told.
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
    // A missing git binary yields `status: null` and `stderr: undefined` with an `error`,
    // so guard both before surfacing a clean message instead of a stack trace.
    const detail =
      (result.stderr ?? "").trim() || result.error?.message || `exit ${result.status ?? "signal"}`;
    return { ok: false, message: `git ${args.join(" ")} failed: ${detail}` };
  }
  return { ok: true, stdout: result.stdout };
}

/** Validate the endpoints as artifact refs (before any spawn) then capture the byte-stable
 * patch for `base...head` — the same three-dot merge-base range and the same
 * `DIFF_CONFIG`/`DIFF_ARGS` the app re-derives, so `rvw diff`, the emit gate, and the rendered
 * review all describe the exact same bytes.
 *
 * The endpoints arriving here are already artifact-shaped: a live range came through
 * `cli/range.ts`, which turned whatever revision the agent typed into a branch name or a full
 * sha, and a finished artifact's came through the schema. The `ReviewRef` check is therefore
 * not a user-facing rejection but the spawn boundary itself — a hand-edited artifact must not
 * smuggle a flag or a rev expression into a `git` child, and validating before the spawn is
 * how every other ref-bearing path in this codebase behaves. */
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

/** The diff a finished artifact's anchors place against. Refs-only is the common path
 * the CLI emits: no `patch` is stored, so the diff is re-derived live from the artifact's own
 * `repo`/`base`/`head` — the same `base...head` capture the app renders from, so a
 * re-validation matches what a reviewer sees, but it needs the repo present. A rare imported
 * artifact that still carries a frozen `patch` is honored verbatim (no git), so it validates
 * offline exactly as the app renders it frozen.
 *
 * Never `reviewedHead`, though a branch has often moved on from it by the time a review is checked
 * again: it is provenance, and the app places at `head` (`src/shared/review.ts` says so on the
 * field). `check` answers "does this open clean?", so a check placed at the commit the review was
 * written against passed reviews whose anchors the window, at the branch's tip, shows as absent.
 * A draft is the one review held to the commits it was written against, by its pins. */
export function artifactDiff(env: NodeJS.ProcessEnv, artifact: ReviewArtifact): PatchCapture {
  if (artifact.patch !== undefined && artifact.patch.length > 0) {
    return { ok: true, patch: artifact.patch };
  }
  return capturePatch(env, artifact.repo, artifact.base, artifact.head);
}

/** The diff a written review was made against: its embedded patch (`frozen`, so every anchor
 * places, as the app reads it), else `base...` the commit it records as reviewed — its head when
 * an older rvw recorded none — captured in `repo`. Unlike `artifactDiff`, which asks whether the
 * review opens clean at its head now, this is the code the findings were written about: what
 * `rvw brief` hands a fixer and what `rvw carry` carries a deletions-side finding from. One reading
 * for both, so the two verbs cannot disagree about one review. */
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
