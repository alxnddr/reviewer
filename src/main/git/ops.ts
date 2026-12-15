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
  type GitFailure,
  type GitResult,
  type LogEntry,
  type LogRange,
  type Patch,
  type RepoPath,
  type ReviewRef,
} from "../../shared/git";
import { UNTRUSTED_TREE_CONFIG, type GitRunFailure, type GitRunner } from "./runner";
import { redactUrlCredentials } from "../../shared/pull-request";
import { withoutUnshowable } from "../../shared/unshowable";
import { parseBranchList, parseCommitLog } from "./parse";
import { DIFF_ARGS, DIFF_CONFIG, committedDiff, rangeSpec } from "../../shared/node/git-diff";

const LOG_FORMAT = "--format=%H%x1f%h%x1f%an%x1f%aI%x1f%s";

const LOG_MAX_COUNT = 2000;

function failure(gitFailure: GitFailure): { ok: false; failure: GitFailure } {
  return { ok: false, failure: gitFailure };
}

function mapRunFailure(runFailure: GitRunFailure, repoPath: string): GitFailure {
  switch (runFailure.code) {
    case "gitMissing":
      return { code: "gitMissing" };
    case "cwdMissing":
      return { code: "notARepo", path: runFailure.cwd };
    case "outputOverflow":
      return { code: "outputOverflow", limitBytes: runFailure.limitBytes };
    case "timeout":
      return { code: "timeout" };
    case "cancelled":
      return { code: "cancelled" };
    case "exited": {
      console.error(`git exited with ${runFailure.exitCode ?? "signal"}: ${runFailure.stderr}`);
      if (/not a git repository|must be run in a work tree/iu.test(runFailure.stderr)) {
        return { code: "notARepo", path: repoPath };
      }
      if (
        /unknown revision|bad revision|ambiguous argument|not a valid (?:commit|object) name/iu.test(
          runFailure.stderr,
        )
      ) {
        return { code: "unknownRevision" };
      }
      return { code: "unexpected" };
    }
    default:
      return assertNever(runFailure);
  }
}

export async function validateRepo(runner: GitRunner, path: string): Promise<GitResult<RepoInfo>> {
  const result = await runner.run({
    cwd: path,
    subcommand: "rev-parse",
    args: ["--show-toplevel"],
  });
  if (!result.ok) return failure(mapRunFailure(result.failure, path));
  const toplevel = result.stdout.trim();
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
    const result = await runner.run({
      cwd: repoPath,
      subcommand: "rev-parse",
      args: ["--quiet", "--verify", `${ref}^{commit}`],
      okExitCodes: [0, 1],
    });
    if (!result.ok) return failure(mapRunFailure(result.failure, repoPath));
    if (result.stdout.trim().length === 0) {
      missing.push(ref);
    }
  }
  return { ok: true, value: missing };
}

export async function listBranches(
  runner: GitRunner,
  repoPath: RepoPath,
): Promise<GitResult<BranchList>> {
  const refsResult = await runner.run({
    cwd: repoPath,
    subcommand: "for-each-ref",
    args: ["refs/heads", "--format=%(refname:short)"],
  });
  if (!refsResult.ok) return failure(mapRunFailure(refsResult.failure, repoPath));
  let branches: BranchName[];
  try {
    branches = parseBranchList(refsResult.stdout).map((name) => BranchName.parse(name));
  } catch (error) {
    console.error("git for-each-ref output did not match the expected format:", error);
    return failure({ code: "unexpected" });
  }

  const currentResult = await runner.run({
    cwd: repoPath,
    subcommand: "branch",
    args: ["--show-current"],
  });
  if (!currentResult.ok) return failure(mapRunFailure(currentResult.failure, repoPath));
  const currentName = currentResult.stdout.trim();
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
      defaultBranch: await detectDefaultBranch(runner, repoPath, branches, currentBranch),
      currentBranch,
    },
  };
}

async function detectDefaultBranch(
  runner: GitRunner,
  repoPath: RepoPath,
  branches: BranchName[],
  currentBranch: BranchName | null,
): Promise<BranchName | null> {
  const originHead = await runner.run({
    cwd: repoPath,
    subcommand: "symbolic-ref",
    args: ["--quiet", "refs/remotes/origin/HEAD"],
  });
  if (originHead.ok) {
    const name = originHead.stdout.trim().replace(/^refs\/remotes\/origin\//u, "");
    const local = branches.find((branch) => branch === name);
    if (local !== undefined) return local;
  }
  return (
    branches.find((branch) => branch === "main") ??
    branches.find((branch) => branch === "master") ??
    currentBranch
  );
}

export async function getCommitLog(
  runner: GitRunner,
  repoPath: RepoPath,
  range: LogRange | null,
): Promise<GitResult<CommitLog>> {
  let isDirty = false;
  if (range === null) {
    const statusResult = await runner.run({
      cwd: repoPath,
      subcommand: "status",
      args: ["--porcelain", "-z"],
    });
    if (!statusResult.ok) return failure(mapRunFailure(statusResult.failure, repoPath));
    isDirty = statusResult.stdout.length > 0;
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
      const headResult = await runner.run({
        cwd: repoPath,
        subcommand: "rev-parse",
        args: ["--quiet", "--verify", "HEAD"],
        okExitCodes: [0, 1],
      });
      if (!headResult.ok) return failure(mapRunFailure(headResult.failure, repoPath));
      const hasHead = headResult.stdout.trim().length > 0;
      return hasHead
        ? diffWorkingTree(runner, repoPath, ["HEAD"])
        : diffWorkingTree(runner, repoPath, ["--cached"]);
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
  const parentResult = await runner.run({
    cwd: repoPath,
    subcommand: "rev-parse",
    args: ["--quiet", "--verify", `${first}^`],
    okExitCodes: [0, 1],
  });
  if (!parentResult.ok) return failure(mapRunFailure(parentResult.failure, repoPath));
  const parent = parentResult.stdout.trim();
  if (parent.length > 0) return { ok: true, value: parent };

  const commitResult = await runner.run({
    cwd: repoPath,
    subcommand: "rev-parse",
    args: ["--quiet", "--verify", `${first}^{commit}`],
    okExitCodes: [0, 1],
  });
  if (!commitResult.ok) return failure(mapRunFailure(commitResult.failure, repoPath));
  if (commitResult.stdout.trim().length === 0) return failure({ code: "unknownRevision" });

  const emptyTree = await runner.run({
    cwd: repoPath,
    subcommand: "hash-object",
    args: ["-t", "tree", "/dev/null"],
  });
  if (!emptyTree.ok) return failure(mapRunFailure(emptyTree.failure, repoPath));
  return { ok: true, value: emptyTree.stdout.trim() };
}

async function diffCommitted(
  runner: GitRunner,
  repoPath: RepoPath,
  revs: readonly string[],
): Promise<GitResult<Patch>> {
  const result = await runner.run({
    cwd: repoPath,
    ...committedDiff(revs),
  });
  if (!result.ok) return failure(mapRunFailure(result.failure, repoPath));
  return { ok: true, value: { patch: result.stdout } };
}

async function diffWorkingTree(
  runner: GitRunner,
  repoPath: RepoPath,
  revs: readonly string[],
): Promise<GitResult<Patch>> {
  const tracked = await diffCommitted(runner, repoPath, revs);
  if (!tracked.ok) return tracked;

  const untracked = await runner.run({
    cwd: repoPath,
    subcommand: "ls-files",
    args: ["--others", "--exclude-standard", "-z"],
  });
  if (!untracked.ok) return failure(mapRunFailure(untracked.failure, repoPath));
  const untrackedPaths = untracked.stdout.split("\0").filter((path) => path.length > 0);

  const parts = [tracked.value.patch];
  let totalBytes = Buffer.byteLength(tracked.value.patch);
  for (const path of untrackedPaths) {
    const fileDiff = await runner.run({
      cwd: repoPath,
      config: DIFF_CONFIG,
      subcommand: "diff",
      args: [...DIFF_ARGS, "--no-index", "--", "/dev/null", path],
      okExitCodes: [0, 1],
    });
    if (!fileDiff.ok) return failure(mapRunFailure(fileDiff.failure, repoPath));
    totalBytes += Buffer.byteLength(fileDiff.stdout);
    if (totalBytes > runner.maxOutputBytes) {
      return failure({ code: "outputOverflow", limitBytes: runner.maxOutputBytes });
    }
    parts.push(fileDiff.stdout);
  }

  return { ok: true, value: { patch: parts.join("") } };
}

const REMOTE_TIMEOUT_MS = 10 * 60 * 1000;

const CLONE_TIMEOUT_MS = 30 * 60 * 1000;

const REMOTE_DETAIL_MAX = 300;

export function remoteFailureDetail(stderr: string): string {
  const lines = withoutUnshowable(stderr)
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const remote = lines.find((line) => /^remote:\s*\S/u.test(line));
  const fatal = lines.findLast((line) => /^(?:fatal|error):/u.test(line));
  const chosen = redactUrlCredentials(remote ?? fatal ?? lines.at(-1) ?? "git gave no reason");
  return chosen.length > REMOTE_DETAIL_MAX ? `${chosen.slice(0, REMOTE_DETAIL_MAX - 1)}…` : chosen;
}

export function mapRemoteFailure(
  runFailure: GitRunFailure,
  repoPath: string,
  unknown: "remote" | "local" = "remote",
): GitFailure {
  if (runFailure.code !== "exited") {
    return mapRunFailure(runFailure, repoPath);
  }
  const { stderr } = runFailure;
  const missingRef = /couldn't find remote ref (\S+)/iu.exec(stderr)?.[1];
  if (missingRef !== undefined) {
    console.error(`git (remote) exited with ${runFailure.exitCode ?? "signal"}: ${stderr}`);
    return { code: "remoteRefMissing", ref: missingRef.slice(0, 512) };
  }
  if (
    /repository not found|repository '[^']*' not found|does not appear to be a git repository|returned error: 404/iu.test(
      stderr,
    )
  ) {
    console.error(`git (remote) exited with ${runFailure.exitCode ?? "signal"}: ${stderr}`);
    return { code: "remoteNotFound" };
  }
  if (
    /terminal prompts disabled|could not read (?:username|password)|authentication failed|invalid username or (?:password|token)|permission denied \(|host key verification failed|returned error: 40[13]/iu.test(
      stderr,
    )
  ) {
    console.error(`git (remote) exited with ${runFailure.exitCode ?? "signal"}: ${stderr}`);
    return { code: "authFailed" };
  }
  if (
    /could not resolve host|failed to connect to|connection (?:timed out|refused|reset)|network is unreachable|operation timed out|no route to host/iu.test(
      stderr,
    )
  ) {
    console.error(`git (remote) exited with ${runFailure.exitCode ?? "signal"}: ${stderr}`);
    return { code: "network" };
  }
  if (unknown === "local") {
    return mapRunFailure(runFailure, repoPath);
  }
  console.error(`git (remote) exited with ${runFailure.exitCode ?? "signal"}: ${stderr}`);
  if (/not a git repository|must be run in a work tree/iu.test(stderr)) {
    return { code: "notARepo", path: repoPath };
  }
  return { code: "remoteFailed", detail: remoteFailureDetail(stderr) };
}

export type GitRemote = { name: BranchName; urls: string[] };

export async function listRemotes(
  runner: GitRunner,
  repoPath: string,
): Promise<GitResult<GitRemote[]>> {
  const configured = await runner.run({
    cwd: repoPath,
    subcommand: "config",
    args: ["-z", "--get-regexp", String.raw`^remote\..+\.url$`],
    okExitCodes: [0, 1],
  });
  if (!configured.ok) return failure(mapRunFailure(configured.failure, repoPath));
  const effective = await runner.run({ cwd: repoPath, subcommand: "remote", args: ["-v"] });
  if (!effective.ok) return failure(mapRunFailure(effective.failure, repoPath));

  const urls = new Map<string, Set<string>>();
  const add = (name: string, url: string): void => {
    const set = urls.get(name) ?? new Set<string>();
    set.add(url);
    urls.set(name, set);
  };
  for (const record of configured.stdout.split("\0")) {
    const match = /^remote\.(.+)\.url\n(.*)$/su.exec(record);
    if (match?.[1] !== undefined && match[2] !== undefined) {
      add(match[1], match[2]);
    }
  }
  for (const line of effective.stdout.split("\n")) {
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
  const result = await runner.run({
    cwd: repoPath,
    subcommand: "config",
    args: ["--get", "user.email"],
    okExitCodes: [0, 1],
  });
  if (!result.ok) return failure(mapRunFailure(result.failure, repoPath));
  const email = result.stdout.trim();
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
  const result = await runner.run({
    cwd: repoPath,
    subcommand: "for-each-ref",
    args: [
      "--sort=-committerdate",
      "--format=%(refname)%00%(objectname)%00%(committerdate:iso-strict)%00%(authoremail)",
      "refs/heads",
    ],
  });
  if (!result.ok) return failure(mapRunFailure(result.failure, repoPath));
  const tips: BranchTip[] = [];
  for (const line of result.stdout.split("\n")) {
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
  const result = await runner.run({
    cwd: repoPath,
    subcommand: "rev-list",
    args: ["--count", `${base}..${head}`],
  });
  if (!result.ok) return failure(mapRunFailure(result.failure, repoPath));
  const count = Number(result.stdout.trim());
  return Number.isSafeInteger(count) ? { ok: true, value: count } : failure({ code: "unexpected" });
}

export async function remoteDefaultBranch(
  runner: GitRunner,
  repoPath: string,
  remote: BranchName,
): Promise<GitResult<BranchName | null>> {
  const result = await runner.run({
    cwd: repoPath,
    subcommand: "symbolic-ref",
    args: ["--quiet", `refs/remotes/${remote}/HEAD`],
    okExitCodes: [0, 1],
  });
  if (!result.ok) return failure(mapRunFailure(result.failure, repoPath));
  const prefix = `refs/remotes/${remote}/`;
  const target = result.stdout.trim();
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

export async function fetchRefspecs(
  runner: GitRunner,
  repoPath: string,
  remote: BranchName,
  refspecs: readonly string[],
  signal?: AbortSignal,
): Promise<GitResult<void>> {
  const result = await runner.run({
    cwd: repoPath,
    config: UNTRUSTED_TREE_CONFIG,
    subcommand: "fetch",
    args: [
      "--quiet",
      "--no-tags",
      "--no-write-fetch-head",
      "--no-recurse-submodules",
      "--refmap=",
      remote,
      ...refspecs,
    ],
    timeoutMs: REMOTE_TIMEOUT_MS,
    detached: true,
    ...(signal === undefined ? {} : { signal }),
  });
  return result.ok
    ? { ok: true, value: undefined }
    : failure(mapRemoteFailure(result.failure, repoPath));
}

export async function clonePartial(
  runner: GitRunner,
  parentDir: string,
  url: string,
  name: string,
  signal?: AbortSignal,
): Promise<GitResult<RepoInfo>> {
  const result = await runner.run({
    cwd: parentDir,
    config: UNTRUSTED_TREE_CONFIG,
    subcommand: "clone",
    args: ["--quiet", "--filter=blob:none", "--", url, name],
    timeoutMs: CLONE_TIMEOUT_MS,
    detached: true,
    ...(signal === undefined ? {} : { signal }),
  });
  if (!result.ok) return failure(mapRemoteFailure(result.failure, parentDir));
  return validateRepo(runner, join(parentDir, name));
}

export async function resolveCommit(
  runner: GitRunner,
  repoPath: string,
  ref: string,
): Promise<GitResult<CommitSha | null>> {
  const result = await runner.run({
    cwd: repoPath,
    subcommand: "rev-parse",
    args: ["--quiet", "--verify", `${ref}^{commit}`],
    okExitCodes: [0, 1],
  });
  if (!result.ok) return failure(mapRunFailure(result.failure, repoPath));
  const sha = CommitSha.safeParse(result.stdout.trim());
  return { ok: true, value: sha.success ? sha.data : null };
}

export type WorktreeEntry = {
  path: string;
  head: CommitSha | null;
  branch: string | null;
  main: boolean;
  bare: boolean;
  prunable: boolean;
  locked: string | null;
};

export async function listWorktrees(
  runner: GitRunner,
  repoPath: string,
): Promise<GitResult<WorktreeEntry[]>> {
  const result = await runner.run({
    cwd: repoPath,
    subcommand: "worktree",
    args: ["list", "--porcelain", "-z"],
  });
  if (!result.ok) return failure(mapRunFailure(result.failure, repoPath));
  const entries: WorktreeEntry[] = [];
  for (const record of result.stdout.split("\0\0")) {
    const lines = record.split("\0").filter((line) => line.length > 0);
    const path = lines.find((line) => line.startsWith("worktree "))?.slice("worktree ".length);
    if (path === undefined) {
      continue;
    }
    const head = CommitSha.safeParse(lines.find((line) => line.startsWith("HEAD "))?.slice(5));
    const branch = lines.find((line) => line.startsWith("branch "))?.slice("branch ".length);
    entries.push({
      path,
      head: head.success ? head.data : null,
      branch: branch === undefined ? null : branch.replace(/^refs\/heads\//u, ""),
      main: entries.length === 0,
      bare: lines.includes("bare"),
      prunable: lines.some((line) => line === "prunable" || line.startsWith("prunable ")),
      locked: lockReason(lines),
    });
  }
  return { ok: true, value: entries };
}

function lockReason(lines: readonly string[]): string | null {
  const line = lines.find((candidate) => candidate === "locked" || candidate.startsWith("locked "));
  return line === undefined ? null : line.slice("locked".length).trim();
}

export async function updateRef(
  runner: GitRunner,
  repoPath: string,
  ref: string,
  sha: CommitSha,
): Promise<GitResult<void>> {
  const result = await runner.run({ cwd: repoPath, subcommand: "update-ref", args: [ref, sha] });
  return result.ok
    ? { ok: true, value: undefined }
    : failure(mapRunFailure(result.failure, repoPath));
}

export async function deleteRef(
  runner: GitRunner,
  repoPath: string,
  ref: string,
): Promise<GitResult<void>> {
  const result = await runner.run({ cwd: repoPath, subcommand: "update-ref", args: ["-d", ref] });
  return result.ok
    ? { ok: true, value: undefined }
    : failure(mapRunFailure(result.failure, repoPath));
}

export async function hasUncommittedChanges(
  runner: GitRunner,
  worktreePath: string,
): Promise<GitResult<boolean>> {
  const result = await runner.run({
    cwd: worktreePath,
    config: UNTRUSTED_TREE_CONFIG,
    subcommand: "status",
    args: ["--porcelain", "-z", "--untracked-files=normal"],
  });
  if (!result.ok) return failure(mapRunFailure(result.failure, worktreePath));
  return { ok: true, value: result.stdout.length > 0 };
}

export async function hasUnreachableCommits(
  runner: GitRunner,
  worktreePath: string,
  safeRefsGlob: string,
): Promise<GitResult<boolean>> {
  const result = await runner.run({
    cwd: worktreePath,
    subcommand: "rev-list",
    args: ["-1", "HEAD", "--not", "--branches", "--tags", "--remotes", `--glob=${safeRefsGlob}`],
  });
  if (!result.ok) return failure(mapRunFailure(result.failure, worktreePath));
  return { ok: true, value: result.stdout.trim().length > 0 };
}

export async function addDetachedWorktree(
  runner: GitRunner,
  repoPath: string,
  path: string,
  ref: string,
): Promise<GitResult<void>> {
  const result = await runner.run({
    cwd: repoPath,
    config: UNTRUSTED_TREE_CONFIG,
    subcommand: "worktree",
    args: ["add", "--quiet", "--detach", path, ref],
    timeoutMs: REMOTE_TIMEOUT_MS,
    detached: true,
  });
  return result.ok
    ? { ok: true, value: undefined }
    : failure(mapRemoteFailure(result.failure, repoPath, "local"));
}

export async function switchDetached(
  runner: GitRunner,
  worktreePath: string,
  ref: string,
): Promise<GitResult<void>> {
  const result = await runner.run({
    cwd: worktreePath,
    config: UNTRUSTED_TREE_CONFIG,
    subcommand: "switch",
    args: ["--quiet", "--detach", ref],
    timeoutMs: REMOTE_TIMEOUT_MS,
    detached: true,
  });
  return result.ok
    ? { ok: true, value: undefined }
    : failure(mapRemoteFailure(result.failure, worktreePath, "local"));
}

export async function removeWorktree(
  runner: GitRunner,
  repoPath: string,
  path: string,
): Promise<GitResult<"removed" | "dirty">> {
  const result = await runner.run({
    cwd: repoPath,
    config: UNTRUSTED_TREE_CONFIG,
    subcommand: "worktree",
    args: ["remove", path],
  });
  if (result.ok) return { ok: true, value: "removed" };
  if (
    result.failure.code === "exited" &&
    /contains modified or untracked files/iu.test(result.failure.stderr)
  ) {
    return { ok: true, value: "dirty" };
  }
  return failure(mapRunFailure(result.failure, repoPath));
}
