import { readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { assertNever } from "../../shared/assert";
import { errnoCode } from "../../shared/errors";
import {
  BranchName,
  Commit,
  RepoInfo,
  type BranchList,
  type CommitLog,
  CommitSha,
  type DiffSelection,
  type FileAtRef,
  type FileContentsRequest,
  type FileContentsSource,
  type GitResult,
  type LogEntry,
  type LogRange,
  type Patch,
  type RepoPath,
  type ReviewRef,
} from "../../shared/git";
import { failure, mapRunFailure, runGit } from "./failure";
import type { GitRunner } from "./runner";
import { parseBranchList, parseCommitLog } from "./parse";
import { DIFF_ARGS, DIFF_CONFIG, committedDiff, rangeSpec } from "../../shared/node/git-diff";

const LOG_FORMAT = "--format=%H%x1f%h%x1f%an%x1f%aI%x1f%s";

const LOG_MAX_COUNT = 2000;

export async function validateRepo(runner: GitRunner, path: string): Promise<GitResult<RepoInfo>> {
  const result = await runGit(runner, {
    cwd: path,
    subcommand: "rev-parse",
    args: ["--show-toplevel"],
  });
  if (!result.ok) return result;
  const toplevel = result.value.trim();
  try {
    return { ok: true, value: RepoInfo.parse({ path: toplevel, name: basename(toplevel) }) };
  } catch (error) {
    console.error("git rev-parse --show-toplevel output is not a usable repo path:", error);
    return failure({ code: "unexpected" });
  }
}

export async function resolveRefs(
  runner: GitRunner,
  repoPath: RepoPath,
  refs: readonly ReviewRef[],
): Promise<GitResult<ReviewRef[]>> {
  const missing: ReviewRef[] = [];
  for (const ref of new Set(refs)) {
    const sha = await resolveCommit(runner, repoPath, ref);
    if (!sha.ok) return sha;
    if (sha.value === null) {
      missing.push(ref);
    }
  }
  return { ok: true, value: missing };
}

export async function listBranches(
  runner: GitRunner,
  repoPath: RepoPath,
): Promise<GitResult<BranchList>> {
  const refsResult = await runGit(runner, {
    cwd: repoPath,
    subcommand: "for-each-ref",
    args: ["refs/heads", "--format=%(refname:short)"],
  });
  if (!refsResult.ok) return refsResult;
  let branches: BranchName[];
  try {
    branches = parseBranchList(refsResult.value).map((name) => BranchName.parse(name));
  } catch (error) {
    console.error("git for-each-ref output did not match the expected format:", error);
    return failure({ code: "unexpected" });
  }

  const currentResult = await runGit(runner, {
    cwd: repoPath,
    subcommand: "branch",
    args: ["--show-current"],
  });
  if (!currentResult.ok) return currentResult;
  const currentName = currentResult.value.trim();
  let currentBranch: BranchName | null;
  try {
    currentBranch = currentName.length > 0 ? BranchName.parse(currentName) : null;
  } catch (error) {
    console.error("git branch --show-current output did not match the expected format:", error);
    return failure({ code: "unexpected" });
  }

  return {
    ok: true,
    value: {
      branches,
      defaultBranch:
        pickDefaultBranch(branches, await originHead(runner, repoPath)) ?? currentBranch,
      currentBranch,
    },
  };
}

export function pickDefaultBranch(
  branches: readonly BranchName[],
  originDefault: BranchName | null,
): BranchName | null {
  const local = (name: string | null): BranchName | null =>
    branches.find((branch) => branch === name) ?? null;
  return local(originDefault) ?? local("main") ?? local("master");
}

export async function originHead(runner: GitRunner, repoPath: string): Promise<BranchName | null> {
  const origin = await remoteDefaultBranch(runner, repoPath, "origin");
  return origin.ok ? origin.value : null;
}

export async function getCommitLog(
  runner: GitRunner,
  repoPath: RepoPath,
  range: LogRange | null,
): Promise<GitResult<CommitLog>> {
  let isDirty = false;
  if (range === null) {
    const statusResult = await runGit(runner, {
      cwd: repoPath,
      subcommand: "status",
      args: ["--porcelain", "-z"],
    });
    if (!statusResult.ok) return statusResult;
    isDirty = statusResult.value.length > 0;
  }

  const logArgs = ["-z", `--max-count=${LOG_MAX_COUNT}`, LOG_FORMAT];
  if (range !== null) {
    logArgs.push(range.base === null ? range.head : `${range.base}..${range.head}`);
  }
  logArgs.push("--");
  const logResult = await runner.run({ cwd: repoPath, subcommand: "log", args: logArgs });

  let commits: LogEntry[];
  if (logResult.ok) {
    try {
      commits = parseCommitLog(logResult.stdout).map((parsed) => ({
        kind: "commit",
        commit: Commit.parse(parsed),
      }));
    } catch (error) {
      console.error("git log output did not match the expected format:", error);
      return failure({ code: "unexpected" });
    }
  } else if (
    logResult.failure.code === "exited" &&
    /does not have any commits yet/iu.test(logResult.failure.stderr)
  ) {
    commits = [];
  } else {
    return failure(mapRunFailure(logResult.failure, repoPath));
  }

  const entries: LogEntry[] = isDirty ? [{ kind: "uncommitted" }, ...commits] : commits;
  return { ok: true, value: { entries } };
}

export async function getDiff(
  runner: GitRunner,
  repoPath: RepoPath,
  selection: DiffSelection,
): Promise<GitResult<Patch>> {
  switch (selection.kind) {
    case "branches":
    case "reviewRefs":
      return diffCommitted(runner, repoPath, [rangeSpec(selection.base, selection.head)]);
    case "commitRange": {
      const base = await resolveRangeBase(runner, repoPath, selection.first);
      if (!base.ok) return base;
      const ancestry = await verifyAncestry(runner, repoPath, selection.first, selection.last);
      if (!ancestry.ok) return ancestry;
      return diffCommitted(runner, repoPath, [base.value, selection.last]);
    }
    case "commitRangeWithUncommitted": {
      const base = await resolveRangeBase(runner, repoPath, selection.first);
      if (!base.ok) return base;
      const ancestry = await verifyAncestry(runner, repoPath, selection.first, "HEAD");
      if (!ancestry.ok) return ancestry;
      return diffWorkingTree(runner, repoPath, [base.value]);
    }
    case "uncommitted": {
      const head = await runGit(runner, {
        cwd: repoPath,
        subcommand: "rev-parse",
        args: ["--quiet", "--verify", "HEAD"],
        okExitCodes: [0, 1],
      });
      if (!head.ok) return head;
      return diffWorkingTree(runner, repoPath, [
        head.value.trim().length > 0 ? "HEAD" : "--cached",
      ]);
    }
    default:
      return assertNever(selection);
  }
}

function isPathAbsentAtRef(stderr: string): boolean {
  return /does not exist in|exists on disk, but not in/iu.test(stderr);
}

function revForShowSource(
  source: Extract<FileContentsSource, { kind: "ref" | "parentOf" | "head" }>,
): string {
  switch (source.kind) {
    case "ref":
      return source.ref;
    case "parentOf":
      return `${source.commit}^`;
    case "head":
      return "HEAD";
    default:
      return assertNever(source);
  }
}

export async function getFileContents(
  runner: GitRunner,
  request: FileContentsRequest,
): Promise<GitResult<FileAtRef>> {
  const { repoPath, source, path } = request;
  if (source.kind === "worktree") {
    return readWorktreeFile(repoPath, path);
  }
  const result = await runner.run({
    cwd: repoPath,
    subcommand: "show",
    args: [`${revForShowSource(source)}:${path}`],
  });
  if (result.ok) return { ok: true, value: { kind: "present", text: result.stdout } };
  if (result.failure.code === "exited" && isPathAbsentAtRef(result.failure.stderr)) {
    return { ok: true, value: { kind: "absent" } };
  }
  return failure(mapRunFailure(result.failure, repoPath));
}

async function readWorktreeFile(repoPath: RepoPath, path: string): Promise<GitResult<FileAtRef>> {
  try {
    const text = await readFile(join(repoPath, path), "utf8");
    return { ok: true, value: { kind: "present", text } };
  } catch (error) {
    const code = errnoCode(error);
    if (code === "ENOENT" || code === "EISDIR") {
      return { ok: true, value: { kind: "absent" } };
    }
    return failure({ code: "unexpected" });
  }
}

export async function verifyAncestry(
  runner: GitRunner,
  repoPath: RepoPath,
  ancestor: string,
  descendant: string,
): Promise<GitResult<void>> {
  const result = await runner.run({
    cwd: repoPath,
    subcommand: "merge-base",
    args: ["--is-ancestor", ancestor, descendant],
  });
  if (result.ok) return { ok: true, value: undefined };
  if (result.failure.code === "exited" && result.failure.exitCode === 1) {
    return failure({ code: "invalidRange" });
  }
  return failure(mapRunFailure(result.failure, repoPath));
}

async function resolveRangeBase(
  runner: GitRunner,
  repoPath: RepoPath,
  first: CommitSha,
): Promise<GitResult<string>> {
  const parent = await runGit(runner, {
    cwd: repoPath,
    subcommand: "rev-parse",
    args: ["--quiet", "--verify", `${first}^`],
    okExitCodes: [0, 1],
  });
  if (!parent.ok) return parent;
  if (parent.value.trim().length > 0) return { ok: true, value: parent.value.trim() };

  const commit = await resolveCommit(runner, repoPath, first);
  if (!commit.ok) return commit;
  if (commit.value === null) return failure({ code: "unknownRevision" });

  const emptyTree = await runGit(runner, {
    cwd: repoPath,
    subcommand: "hash-object",
    args: ["-t", "tree", "/dev/null"],
  });
  return emptyTree.ok ? { ok: true, value: emptyTree.value.trim() } : emptyTree;
}

async function diffCommitted(
  runner: GitRunner,
  repoPath: RepoPath,
  revs: readonly string[],
): Promise<GitResult<Patch>> {
  const result = await runGit(runner, { cwd: repoPath, ...committedDiff(revs) });
  return result.ok ? { ok: true, value: { patch: result.value } } : result;
}

async function diffWorkingTree(
  runner: GitRunner,
  repoPath: RepoPath,
  revs: readonly string[],
): Promise<GitResult<Patch>> {
  const tracked = await diffCommitted(runner, repoPath, revs);
  if (!tracked.ok) return tracked;

  const untracked = await runGit(runner, {
    cwd: repoPath,
    subcommand: "ls-files",
    args: ["--others", "--exclude-standard", "-z"],
  });
  if (!untracked.ok) return untracked;
  const untrackedPaths = untracked.value.split("\0").filter((path) => path.length > 0);

  const parts = [tracked.value.patch];
  let totalBytes = Buffer.byteLength(tracked.value.patch);
  for (const path of untrackedPaths) {
    const fileDiff = await runGit(runner, {
      cwd: repoPath,
      config: DIFF_CONFIG,
      subcommand: "diff",
      args: [...DIFF_ARGS, "--no-index", "--", "/dev/null", path],
      okExitCodes: [0, 1],
    });
    if (!fileDiff.ok) return fileDiff;
    totalBytes += Buffer.byteLength(fileDiff.value);
    if (totalBytes > runner.maxOutputBytes) {
      return failure({ code: "outputOverflow", limitBytes: runner.maxOutputBytes });
    }
    parts.push(fileDiff.value);
  }

  return { ok: true, value: { patch: parts.join("") } };
}

type GitRemote = { name: BranchName; urls: string[] };

export async function listRemotes(
  runner: GitRunner,
  repoPath: string,
): Promise<GitResult<GitRemote[]>> {
  const configured = await runGit(runner, {
    cwd: repoPath,
    subcommand: "config",
    args: ["-z", "--get-regexp", String.raw`^remote\..+\.url$`],
    okExitCodes: [0, 1],
  });
  if (!configured.ok) return configured;
  const effective = await runGit(runner, { cwd: repoPath, subcommand: "remote", args: ["-v"] });
  if (!effective.ok) return effective;

  const urls = new Map<string, Set<string>>();
  const add = (name: string, url: string): void => {
    const set = urls.get(name) ?? new Set<string>();
    set.add(url);
    urls.set(name, set);
  };
  for (const record of configured.value.split("\0")) {
    const match = /^remote\.(.+)\.url\n(.*)$/su.exec(record);
    if (match?.[1] !== undefined && match[2] !== undefined) {
      add(match[1], match[2]);
    }
  }
  for (const line of effective.value.split("\n")) {
    const match = /^(\S+)\t(.*) \(fetch\)$/u.exec(line);
    if (match?.[1] !== undefined && match[2] !== undefined) {
      add(match[1], match[2]);
    }
  }

  const remotes: GitRemote[] = [];
  for (const [name, set] of urls) {
    const parsed = BranchName.safeParse(name);
    if (parsed.success) {
      remotes.push({ name: parsed.data, urls: [...set] });
    } else {
      console.error(`Ignoring a remote whose name is not a safe argument: ${JSON.stringify(name)}`);
    }
  }
  return { ok: true, value: remotes };
}

export async function userEmail(
  runner: GitRunner,
  repoPath: string,
): Promise<GitResult<string | null>> {
  const result = await runGit(runner, {
    cwd: repoPath,
    subcommand: "config",
    args: ["--get", "user.email"],
    okExitCodes: [0, 1],
  });
  if (!result.ok) return result;
  const email = result.value.trim();
  return { ok: true, value: email.length > 0 ? email : null };
}

export type BranchTip = {
  name: BranchName;
  tip: CommitSha;
  committedAt: string;
  authorEmail: string;
};

const TIP_SEPARATOR = "\u0000";

export async function listBranchTips(
  runner: GitRunner,
  repoPath: string,
): Promise<GitResult<BranchTip[]>> {
  const result = await runGit(runner, {
    cwd: repoPath,
    subcommand: "for-each-ref",
    args: [
      "--sort=-committerdate",
      "--format=%(refname)%00%(objectname)%00%(committerdate:iso-strict)%00%(authoremail)",
      "refs/heads",
    ],
  });
  if (!result.ok) return result;
  const tips: BranchTip[] = [];
  for (const line of result.value.split("\n")) {
    const [ref, sha, committedAt, email] = line.split(TIP_SEPARATOR);
    const name = BranchName.safeParse(ref?.replace(/^refs\/heads\//u, ""));
    const tip = CommitSha.safeParse(sha);
    if (name.success && tip.success && committedAt !== undefined && email !== undefined) {
      tips.push({
        name: name.data,
        tip: tip.data,
        committedAt,
        authorEmail: email.replace(/^<(.*)>$/u, "$1"),
      });
    }
  }
  return { ok: true, value: tips };
}

export async function commitsAhead(
  runner: GitRunner,
  repoPath: string,
  base: string,
  head: string,
): Promise<GitResult<number>> {
  const result = await runGit(runner, {
    cwd: repoPath,
    subcommand: "rev-list",
    args: ["--count", `${base}..${head}`],
  });
  if (!result.ok) return result;
  const count = Number(result.value.trim());
  return Number.isSafeInteger(count) ? { ok: true, value: count } : failure({ code: "unexpected" });
}

export async function remoteDefaultBranch(
  runner: GitRunner,
  repoPath: string,
  remote: BranchName,
): Promise<GitResult<BranchName | null>> {
  const result = await runGit(runner, {
    cwd: repoPath,
    subcommand: "symbolic-ref",
    args: ["--quiet", `refs/remotes/${remote}/HEAD`],
    okExitCodes: [0, 1],
  });
  if (!result.ok) return result;
  const prefix = `refs/remotes/${remote}/`;
  const target = result.value.trim();
  if (!target.startsWith(prefix)) {
    return { ok: true, value: null };
  }
  const parsed = BranchName.safeParse(target.slice(prefix.length));
  return { ok: true, value: parsed.success ? parsed.data : null };
}

export async function defaultBranch(
  runner: GitRunner,
  repoPath: string,
): Promise<GitResult<BranchName | null>> {
  const branches = await listBranches(runner, repoPath);
  return branches.ok ? { ok: true, value: branches.value.defaultBranch } : branches;
}

export async function resolveCommit(
  runner: GitRunner,
  repoPath: string,
  ref: string,
): Promise<GitResult<CommitSha | null>> {
  const result = await runGit(runner, {
    cwd: repoPath,
    subcommand: "rev-parse",
    args: ["--quiet", "--verify", `${ref}^{commit}`],
    okExitCodes: [0, 1],
  });
  if (!result.ok) return result;
  const sha = CommitSha.safeParse(result.value.trim());
  return { ok: true, value: sha.success ? sha.data : null };
}
