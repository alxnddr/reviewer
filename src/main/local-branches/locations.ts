import { createHash } from "node:crypto";
import { basename, join, relative, sep } from "node:path";
import { isInside } from "../pull-request/worktrees";

// Where main keeps what is its own about one of the reader's branches: the worktree it makes when
// the branch is checked out nowhere, the history file, and the reader's command's run directory.
// Each is `<root>/local/<repo name>-<hash8>/<branch>`, the hash of the repository's path telling
// two clones of one name apart, and the names lowercased and escaped so a branch's `/` is one
// segment and a name that differs only by case is one place, as the volume has it.

const LOCAL = "local";
const LEVELS = 3;

/** A name as one path segment: lowercased, with `%`, `/` and `.` written as escapes, so it is
 * never `.`, `..`, a dotfile or two segments. */
function pathComponent(name: string): string {
  return name.toLowerCase().replaceAll("%", "%25").replaceAll("/", "%2f").replaceAll(".", "%2e");
}

function repoHash(repoPath: string): string {
  return createHash("sha256").update(repoPath).digest("hex").slice(0, 8);
}

/** The directory for `branch` of the repository at `repoPath` under `root`. Throws if the join
 * would land anywhere but three levels inside `root`, which the escaping makes impossible. */
export function branchLocation(root: string, repoPath: string, branch: string): string {
  const path = join(
    root,
    LOCAL,
    // A letter before the hash, so the name never reads as a pull request's `<repo>-<number>`.
    `${pathComponent(basename(repoPath))}-h${repoHash(repoPath)}`,
    pathComponent(branch),
  );
  if (!isInside(root, path) || relative(root, path).split(sep).length !== LEVELS) {
    throw new Error(`Refusing a branch path outside ${root}: ${path}`);
  }
  return path;
}

/** The branch's history file under the history directory. */
export function branchHistoryLocation(root: string, repoPath: string, branch: string): string {
  return `${branchLocation(root, repoPath, branch)}.md`;
}

/** The commit main last put its own worktree of the branch on, under `refs/rvw` so a worktree
 * left on a tip the reader has since amended away is not mistaken for work of theirs. */
export function placedBranchRef(repoPath: string, branch: string): string {
  return `refs/rvw/local/${repoHash(repoPath)}/${branch}`;
}

/** How many levels below its root a branch's directory sits. */
export const BRANCH_LOCATION_LEVELS = LEVELS;
