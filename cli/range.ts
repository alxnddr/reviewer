import { BranchName, CommitSha } from "../src/shared/git";
import { git } from "./git";
import type { CliError } from "./errors";

// Which diff a verb is about, worked out rather than demanded. `rvw emit` and `rvw diff` take
// the same optional `--repo/--base/--head` and both resolve them here, so an agent standing in
// the repo it just reviewed types none of them and still gets the range it means.
//
// Two decisions live here and nowhere else. The first is what a default *is*: the repo is the
// cwd's work-tree toplevel, the head is the branch that is checked out, and the base is the
// fork point — against the branch's upstream, else against the repo's default branch. Nothing
// is guessed past that, with one exception the upstream needs: a branch's *own* remote copy
// (`feat` tracking `origin/feat`, which is what `git push -u` sets up) is skipped, because the
// fork point with it is the last push — a pushed branch's review would shrink to its unpushed
// commits, and to nothing once everything is pushed, while still printing a plausible range. A repo with neither an upstream nor a default branch fails naming
// `--base`, because a silently-wrong range is a review of the wrong diff, which is worse than
// no review at all.
//
// The second is what reaches the artifact. `emit` writes refs the app re-derives its diff from
// later, so the stored form has to say what the author meant: a **branch name** when the input
// names one — the review then follows the branch, which is the whole point of reviewing a
// branch — and the **resolved sha** for everything else. A tag, a rev expression, a
// remote-tracking ref, and above all `HEAD`, which names a different commit every time it is
// read: an artifact carrying the literal `HEAD` re-points itself the next time anyone opens it.
// Resolution goes through `git rev-parse --verify <ref>^{commit}`, so any revision git
// understands is accepted; the deny-list below is what runs *before* that spawn, the same
// validate-then-spawn posture `cli/git.ts` takes.
//
// Both decisions used to end at the ref, and the sha the second one had in hand was thrown
// away. It is kept now, as `ResolvedRange.headSha`, because the artifact wants to say which
// commit the review was written against (`reviewedHead`) and the branch name it stores
// deliberately cannot: a review authored at A and opened at D looks identical to one authored
// at D. Nothing about the range changed — the ref written is the ref that was always written.
//
// The base's commit is kept as well (`ResolvedRange.baseSha`), for the draft `rvw init` writes:
// it pins both ends, so a branch base that moves between `check` and `emit` is caught.
//
// The same is true of the defaulted base, which is stored as a bare sha (a fixed point; see
// `defaultBase`): echoed back alone, an agent could not tell which ref the fork point was
// measured from, so a base taken against the wrong ref looked exactly like a right one.
// `ResolvedRange.baseFrom` keeps the name, for the verbs to say it out loud.

/** The range flags every live-range verb shares, all optional — each absent one is resolved
 * from the repo the caller is standing in. */
export type RangeFlags = {
  readonly repo?: string;
  readonly base?: string;
  readonly head?: string;
};

/** A range resolved to the exact three values an artifact carries: the canonical work-tree
 * toplevel and two artifact-ready refs (a branch name or a full sha, never a rev expression
 * and never `HEAD`). What `emit` writes and `diff` captures — one shape, so the two verbs
 * cannot disagree about what `--base main` meant.
 *
 * `headSha` is the fourth value, and it is not a ref: it is the commit `head` named at the
 * moment it was resolved, which the artifact records as `reviewedHead`. It is carried
 * *beside* `head` rather than replacing it because the two answer different questions — what
 * the review follows, and what it was written against — and a branch head is precisely the
 * case where they are not the same string. Always set: every path below resolves a commit
 * before it decides what to write, and the one that cannot resolve one fails instead. */
export type ResolvedRange = {
  readonly repoPath: string;
  readonly base: string;
  readonly head: string;
  readonly headSha: string;
  /** The commit `base` named when it was resolved: the same string as `base` for a defaulted
   * fork point or a pinned ref, and the branch's commit for a branch. A draft pins it
   * (`rvw init`), because a branch base moves on a fetch as surely as a branch head does. */
  readonly baseSha: string;
  /** The ref a *defaulted* base is the fork point with (`origin/main`, `main`), or null when
   * `--base` was given. Not written into the artifact — the stored base is the sha either way
   * — but reported by the verbs, because it is the one input the caller did not choose and
   * cannot otherwise see. */
  readonly baseFrom: string | null;
};

export type RangeResult =
  | { readonly ok: true; readonly range: ResolvedRange }
  | { readonly ok: false; readonly error: CliError };

// The pre-spawn deny-list for a revision *expression* — deliberately far looser than
// `BranchName`, because `HEAD~2`, `v1^`, `@{upstream}` and a short sha are all things git
// resolves and an agent will type. What it still refuses is what could change the meaning of
// the spawn rather than of the revision: control bytes and whitespace (a NUL truncates an
// argument mid-spawn), and a leading `-`, which git would read as a flag. Everything git's own
// revision grammar uses is left alone — `rev-parse --verify` is the authority on whether the
// expression names a commit, and it answers before any diff is captured.
// oxlint-disable-next-line no-control-regex -- rejecting control bytes is the point of this deny-list
const REVISION_FORBIDDEN = /[\u0000-\u0020\u007F]/u;

/** The two spellings of "wherever HEAD happens to point". Resolved to a sha unconditionally,
 * never stored as written: they are the one input whose meaning is guaranteed to change. */
const MOVING_REFS = new Set(["HEAD", "@"]);

function usableRevision(input: string): boolean {
  return (
    input.length > 0 &&
    input.length <= 255 &&
    !REVISION_FORBIDDEN.test(input) &&
    !input.startsWith("-")
  );
}

function badRef(flag: string, input: string, detail: string): CliError {
  return { code: "badRef", message: `${flag} ${input} ${detail}` };
}

/** The repo, the base, and the head — each taken from its flag when given and resolved from
 * the repo otherwise. Order matters: the repo is settled first because every later question is
 * asked *of* it, and the head before the base because the default base is a fork point and a
 * fork point needs two endpoints. `env` and `cwd` are the caller's (`cli/context.ts`) rather
 * than the process's, so a test proves the defaults without changing directory and every git
 * child below spawns into an environment the caller chose. */
export function resolveRange(env: NodeJS.ProcessEnv, flags: RangeFlags, cwd: string): RangeResult {
  const toplevel = git(env, flags.repo ?? cwd, {
    subcommand: "rev-parse",
    args: ["--show-toplevel"],
  });
  if (!toplevel.ok) {
    return { ok: false, error: { code: "gitFailed", message: toplevel.message } };
  }
  const repoPath = toplevel.stdout.trim();

  const head =
    flags.head === undefined
      ? defaultHead(env, repoPath)
      : resolveRef(env, repoPath, "--head", flags.head);
  if (!head.ok) {
    return head;
  }

  if (flags.base !== undefined) {
    const base = resolveRef(env, repoPath, "--base", flags.base);
    if (!base.ok) {
      return base;
    }
    return {
      ok: true,
      range: {
        repoPath,
        base: base.ref,
        head: head.ref,
        headSha: head.sha,
        baseSha: base.sha,
        baseFrom: null,
      },
    };
  }

  const base = defaultBase(env, repoPath, head.ref);
  if (!base.ok) {
    return base;
  }
  return {
    ok: true,
    range: {
      repoPath,
      base: base.sha,
      head: head.ref,
      headSha: head.sha,
      baseSha: base.sha,
      baseFrom: base.from,
    },
  };
}

export type RefResult =
  /** `ref` is what the artifact stores; `sha` is what it resolved to. They differ only for a
   * local branch — the one input this module deliberately writes back as written — and
   * carrying both is what lets `emit` record the branch *and* the commit without asking git a
   * second time for something it has already answered. */
  | { readonly ok: true; readonly ref: string; readonly sha: string }
  | { readonly ok: false; readonly error: CliError };

/** One given ref turned into the form the artifact stores. Validated, then resolved, then
 * *classified*: `--symbolic-full-name` says whether the input was a local branch, and only a
 * local branch is written back as written. A remote-tracking ref, a tag, and a rev expression
 * all become the sha they named, because none of them is a thing the reader is meant to follow
 * — and `HEAD`/`@` short-circuit to the sha before the question is even asked. */
export function resolveRef(
  env: NodeJS.ProcessEnv,
  repo: string,
  flag: string,
  input: string,
): RefResult {
  if (!usableRevision(input)) {
    return {
      ok: false,
      error: badRef(
        flag,
        input,
        "is not a usable revision (no spaces, control bytes, or leading -)",
      ),
    };
  }

  const verified = git(env, repo, {
    subcommand: "rev-parse",
    args: ["--verify", `${input}^{commit}`],
  });
  if (!verified.ok) {
    return { ok: false, error: badRef(flag, input, "is not a commit this repo can resolve") };
  }
  const sha = verified.stdout.trim();
  if (!CommitSha.safeParse(sha).success) {
    return {
      ok: false,
      error: badRef(flag, input, `resolved to ${sha}, which is not a commit sha`),
    };
  }

  if (MOVING_REFS.has(input)) {
    return { ok: true, ref: sha, sha };
  }

  const branch = localBranchName(env, repo, input);
  return { ok: true, ref: branch ?? sha, sha };
}

/** The local branch `input` names, or null when it names anything else. `--symbolic-full-name`
 * prints `refs/heads/<name>` for a branch, `refs/remotes/...`/`refs/tags/...` for the other
 * ref kinds, and nothing at all for a sha or a rev expression — so one call separates the ref
 * that should follow the branch from the refs that should be pinned. The name is re-parsed
 * through `BranchName`: it is about to be written into an artifact whose schema will demand it,
 * and a ref git accepts but the schema would not must fall back to the sha rather than emit a
 * file that cannot be re-read. */
function localBranchName(env: NodeJS.ProcessEnv, repo: string, input: string): string | null {
  const symbolic = git(env, repo, {
    subcommand: "rev-parse",
    args: ["--symbolic-full-name", input],
  });
  if (!symbolic.ok) {
    return null;
  }
  const full = symbolic.stdout.trim();
  const prefix = "refs/heads/";
  if (!full.startsWith(prefix)) {
    return null;
  }
  const name = full.slice(prefix.length);
  return BranchName.safeParse(name).success ? name : null;
}

/** The head nobody named: the branch that is checked out, so the review follows it, falling
 * back to the resolved sha on a detached HEAD. An unborn branch has no commit to review, and
 * that surfaces as the `rev-parse` failure it is. */
function defaultHead(env: NodeJS.ProcessEnv, repo: string): RefResult {
  // The sha first, whichever form the ref takes. It is the failure that matters — an unborn
  // branch has no commit to review, and asking for the name first would have answered one
  // before discovering there is nothing behind it — and it is also the commit the artifact
  // records as `reviewedHead`, which a branch head has to carry too.
  const resolved = git(env, repo, { subcommand: "rev-parse", args: ["--verify", "HEAD^{commit}"] });
  if (!resolved.ok) {
    return {
      ok: false,
      error: {
        code: "gitFailed",
        message: `${repo} has no commit at HEAD to review — pass --head explicitly`,
      },
    };
  }
  const sha = resolved.stdout.trim();
  const symbolic = git(env, repo, {
    subcommand: "symbolic-ref",
    args: ["--short", "--quiet", "HEAD"],
  });
  if (symbolic.ok) {
    const name = symbolic.stdout.trim();
    if (BranchName.safeParse(name).success) {
      return { ok: true, ref: name, sha };
    }
  }
  return { ok: true, ref: sha, sha };
}

/** A defaulted base: the fork-point sha, and the ref it was measured from. */
type ForkPointResult =
  | { readonly ok: true; readonly sha: string; readonly from: string }
  | { readonly ok: false; readonly error: CliError };

/** The base nobody named: the fork point of `head`, which is the commit a reader would call
 * "where this work started". Tried in the order of how much the repo actually knows — the
 * branch's upstream first, then the repo's default branch (`origin/HEAD`, then the two names a
 * repo without a remote almost always uses). The result is always a **sha**, because a base is
 * a fixed point: a base stored as `origin/main` would slide forward every fetch and quietly
 * shrink the review. When nothing answers, that is reported rather than papered over with a
 * guess — the one thing a review range must never be. */
function defaultBase(env: NodeJS.ProcessEnv, repo: string, head: string): ForkPointResult {
  for (const candidate of baseCandidates(env, repo, head)) {
    const forkPoint = git(env, repo, { subcommand: "merge-base", args: [candidate, head] });
    if (!forkPoint.ok) {
      continue;
    }
    const sha = forkPoint.stdout.trim();
    if (CommitSha.safeParse(sha).success) {
      return { ok: true, sha, from: candidate };
    }
  }
  return {
    ok: false,
    error: {
      code: "noBase",
      message: `cannot work out a base for ${head}: no upstream other than its own pushed copy, and no default branch (origin/HEAD, main, master) — pass --base explicitly`,
    },
  };
}

/** The refs a fork point may be measured from, best first. Each is checked to exist before it
 * is offered, so `merge-base` is only ever asked about a ref the repo has.
 *
 * The upstream asked for is `head`'s own (`<head>@{upstream}`), not the checked-out branch's —
 * with `--head other` the two differ, and the fork point is a question about `head`. A sha
 * head has no upstream and simply skips the step. */
function baseCandidates(env: NodeJS.ProcessEnv, repo: string, head: string): string[] {
  const candidates: string[] = [];
  const upstream = branchUpstream(env, repo, head);
  if (upstream !== null) {
    candidates.push(upstream);
  }
  const originHead = git(env, repo, {
    subcommand: "rev-parse",
    args: ["--abbrev-ref", "origin/HEAD"],
  });
  if (originHead.ok && originHead.stdout.trim().length > 0) {
    candidates.push(originHead.stdout.trim());
  }
  for (const fallback of ["main", "master"]) {
    if (
      git(env, repo, {
        subcommand: "rev-parse",
        args: ["--verify", "--quiet", `${fallback}^{commit}`],
      }).ok
    ) {
      candidates.push(fallback);
    }
  }
  return candidates;
}

/** The upstream of branch `head` worth measuring a fork point from, or null.
 *
 * Null for a head with no upstream (a sha, a branch never pushed) and — the case this exists
 * for — for an upstream that is the branch's own copy on a remote: `branch.<head>.merge` naming
 * `refs/heads/<head>` is what `git push -u` writes, and the fork point with that copy is the
 * last push rather than where the work started. Compared on the merge ref rather than on the
 * upstream's short name, because a remote name may itself contain `/` and `origin/feat` cannot
 * be split reliably; the merge ref is the remote branch's own name, unambiguous. An upstream
 * that is a *different* branch (`feat` tracking `origin/main`, the `checkout -b feat
 * origin/main` setup) is the integration branch the author named, and is kept. */
function branchUpstream(env: NodeJS.ProcessEnv, repo: string, head: string): string | null {
  if (!BranchName.safeParse(head).success) {
    return null;
  }
  const upstream = git(env, repo, {
    subcommand: "rev-parse",
    args: ["--abbrev-ref", "--symbolic-full-name", `${head}@{upstream}`],
  });
  const name = upstream.ok ? upstream.stdout.trim() : "";
  if (name.length === 0) {
    return null;
  }
  const merge = git(env, repo, { subcommand: "config", args: ["--get", `branch.${head}.merge`] });
  if (merge.ok && merge.stdout.trim() === `refs/heads/${head}`) {
    return null;
  }
  return name;
}
