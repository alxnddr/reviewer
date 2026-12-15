import { createHash } from "node:crypto";
import { basename, join, relative, sep } from "node:path";
import { isInside } from "../pull-request/worktrees";

const LOCAL = "local";
const LEVELS = 3;

function pathComponent(name: string): string {
  return name.toLowerCase().replaceAll("%", "%25").replaceAll("/", "%2f").replaceAll(".", "%2e");
}

function repoHash(repoPath: string): string {
  return createHash("sha256").update(repoPath).digest("hex").slice(0, 8);
}

export function branchLocation(root: string, repoPath: string, branch: string): string {
  const path = join(
    root,
    LOCAL,
    `${pathComponent(basename(repoPath))}-h${repoHash(repoPath)}`,
    pathComponent(branch),
  );
  if (!isInside(root, path) || relative(root, path).split(sep).length !== LEVELS) {
    throw new Error(`Refusing a branch path outside ${root}: ${path}`);
  }
  return path;
}

export function branchHistoryLocation(root: string, repoPath: string, branch: string): string {
  return `${branchLocation(root, repoPath, branch)}.md`;
}

export function placedBranchRef(repoPath: string, branch: string): string {
  return `refs/rvw/local/${repoHash(repoPath)}/${branch}`;
}

export const BRANCH_LOCATION_LEVELS = LEVELS;
