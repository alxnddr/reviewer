import { randomUUID } from "node:crypto";
import { constants as fsConstants } from "node:fs";
import {
  chmod,
  lstat,
  mkdir,
  open,
  realpath,
  rename,
  rm,
  writeFile,
  type FileHandle,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import type { CommandRunRequest, CommandTarget } from "../../shared/agent-command-ipc";
import type { BranchName } from "../../shared/git";
import type { PullRequest } from "../../shared/pull-request";
import { branchHistoryLocation, branchLocation } from "../local-branches/locations";
import { isLevelsInside, realPath } from "../paths";
import { historyLocation } from "../pull-request/history";
import { worktreeLocation } from "../pull-request/worktrees";

export type RunFiles = { promptFile: string; stdoutLog: string; stderrLog: string };
export type OpenedOutputs = { stdout: FileHandle; stderr: FileHandle };

type TargetLocation = { path: string; levels: number };

type RunPlaceDeps = {
  worktreesDir: string;
  runsDir: string;
  branchCheckout: (repo: string, branch: BranchName) => Promise<string | null>;
};

type PreparedRun = { files: RunFiles; outputs: OpenedOutputs };

const OUTPUT_FLAGS =
  fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_TRUNC | fsConstants.O_NOFOLLOW;

function targetLocation(root: string, target: CommandTarget): TargetLocation {
  switch (target.kind) {
    case "pullRequest":
      return { path: worktreeLocation(root, target.pullRequest), levels: 2 };
    case "branch":
      return { path: branchLocation(root, target.repo, target.branch), levels: 3 };
  }
}

async function prepareRun(
  runsDir: string,
  target: CommandTarget,
  prompt: string,
): Promise<RunFiles> {
  await mkdir(runsDir, { recursive: true, mode: 0o700 });
  const root = await realpath(runsDir);
  const { path: directory, levels } = targetLocation(root, target);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  if (
    !isLevelsInside(root, await realpath(dirname(directory)), levels - 1) ||
    (await realpath(directory)) !== directory
  ) {
    throw new Error(`Refusing a run directory outside ${root}: ${directory}`);
  }
  await chmod(directory, 0o700);
  const files: RunFiles = {
    promptFile: join(directory, "prompt.md"),
    stdoutLog: join(directory, "stdout.log"),
    stderrLog: join(directory, "stderr.log"),
  };
  const temp = join(directory, `.${randomUUID()}.tmp`);
  try {
    await writeFile(temp, prompt, { encoding: "utf8", flag: "wx", mode: 0o600 });
    await rename(temp, files.promptFile);
  } catch (error) {
    await rm(temp, { force: true }).catch(() => {});
    throw error;
  }
  return files;
}

async function openOutputs(files: RunFiles): Promise<OpenedOutputs> {
  const stdout = await open(files.stdoutLog, OUTPUT_FLAGS, 0o600);
  try {
    return { stdout, stderr: await open(files.stderrLog, OUTPUT_FLAGS, 0o600) };
  } catch (error) {
    await stdout.close();
    throw error;
  }
}

async function ownDirectory(path: string | null): Promise<string | null> {
  if (path === null || (await realPath(path)) !== path) {
    return null;
  }
  try {
    return (await lstat(path)).isDirectory() ? path : null;
  } catch {
    return null;
  }
}

async function worktreeOf(worktreesDir: string, pr: PullRequest): Promise<string | null> {
  const root = await realPath(worktreesDir);
  return root === null ? null : ownDirectory(worktreeLocation(root, pr));
}

export async function historyOf(historyDir: string, target: CommandTarget): Promise<string> {
  const root = await realPath(historyDir);
  if (root === null) {
    return "";
  }
  const path =
    target.kind === "pullRequest"
      ? historyLocation(root, target.pullRequest)
      : branchHistoryLocation(root, target.repo, target.branch);
  try {
    return (await lstat(path)).isFile() ? path : "";
  } catch {
    return "";
  }
}

export function workingDirectory(
  deps: RunPlaceDeps,
  target: CommandTarget,
): Promise<string | null> {
  return target.kind === "pullRequest"
    ? worktreeOf(deps.worktreesDir, target.pullRequest)
    : deps.branchCheckout(target.repo, target.branch).then(ownDirectory);
}

export async function runFiles(
  deps: Pick<RunPlaceDeps, "runsDir">,
  request: CommandRunRequest,
): Promise<PreparedRun | null> {
  try {
    const files = await prepareRun(deps.runsDir, request.target, request.prompt);
    return { files, outputs: await openOutputs(files) };
  } catch (error) {
    console.error("The prompt file for the reader's command could not be written:", error);
    return null;
  }
}
