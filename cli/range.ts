import { BranchName, CommitSha } from "../src/shared/git";
import { git } from "./git";
import type { CliError } from "./errors";

export type RangeFlags = {
  readonly repo?: string;
  readonly base?: string;
  readonly head?: string;
};

export type ResolvedRange = {
  readonly repoPath: string;
  readonly base: string;
  readonly head: string;
  readonly headSha: string;
  readonly baseSha: string;
  readonly baseFrom: string | null;
};

export type RangeResult =
  | { readonly ok: true; readonly range: ResolvedRange }
  | { readonly ok: false; readonly error: CliError };

// oxlint-disable-next-line no-control-regex -- rejecting control bytes is the point of this deny-list
const REVISION_FORBIDDEN = /[\u0000-\u0020\u007F]/u;

// HEAD and @ name a different commit on every read, so they are stored as the sha.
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
  | { readonly ok: true; readonly ref: string; readonly sha: string }
  | { readonly ok: false; readonly error: CliError };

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

function defaultHead(env: NodeJS.ProcessEnv, repo: string): RefResult {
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

type ForkPointResult =
  | { readonly ok: true; readonly sha: string; readonly from: string }
  | { readonly ok: false; readonly error: CliError };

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
  // An upstream that is the branch's own pushed copy (push -u) is skipped: its fork point is the last push.
  if (merge.ok && merge.stdout.trim() === `refs/heads/${head}`) {
    return null;
  }
  return name;
}
