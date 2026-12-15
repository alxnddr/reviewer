import type { LocalPrepareFailure } from "../../../shared/local-branches-ipc";
import { gitFailureMessage } from "./git-failure-message";
import type { RefetchFailureWords } from "./pull-request-failure-message";

// Why one of the reader's branches could not be made ready for review (`local:prepare`), in the
// words a branch row shows under its button: the problem, what to do, and the folder it is about.

export function localPrepareFailureWords(
  failure: LocalPrepareFailure | { code: "unexpected" },
): RefetchFailureWords {
  const worktree = "Reviewer's worktree of this branch";
  switch (failure.code) {
    case "notScanned":
      return {
        problem: "This repository is no longer under your projects folders.",
        remedy: "Add its folder in Settings ▸ Branches.",
        path: null,
      };
    case "noSuchBranch":
      return {
        problem: "The branch is gone from its repository.",
        remedy: null,
        path: null,
      };
    case "noDefaultBranch":
      return {
        problem: "This repository has no main or master branch to review against.",
        remedy: null,
        path: null,
      };
    case "worktreeLocked":
      return {
        problem: `git has ${worktree} locked${failure.reason === "" ? "" : ` (${failure.reason})`}, so Reviewer left it alone.`,
        remedy: `If it no longer needs to be, unlock it with: git worktree unlock "${failure.path}". Then press again.`,
        path: failure.path,
      };
    case "worktreeOnBranch":
      return {
        problem: `${worktree} was switched to the branch ${failure.branch}, so Reviewer left it there.`,
        remedy: "Switch it back to a detached HEAD, then press again. The branch is kept.",
        path: failure.path,
      };
    case "worktreeDirty":
      return failure.reason === "uncommitted"
        ? {
            problem: `${worktree} has changes in it, so Reviewer left it as it is.`,
            remedy: "Commit, stash or discard them there, then press again.",
            path: failure.path,
          }
        : {
            problem: `${worktree} has commits no branch holds, so Reviewer left it as it is.`,
            remedy: "Put them on a branch there, then press again.",
            path: failure.path,
          };
    case "worktreePathTaken":
      return {
        problem: `Something else is where ${worktree} goes, so nothing was written there.`,
        remedy: "Move it aside, then press again.",
        path: failure.path,
      };
    case "git":
      return { problem: gitFailureMessage(failure.failure), remedy: null, path: null };
    case "unexpected":
      return {
        problem: "Reviewer could not make the branch ready.",
        remedy: "Press again.",
        path: null,
      };
  }
}
