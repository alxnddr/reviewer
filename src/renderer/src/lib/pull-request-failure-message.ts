import { assertNever } from "../../../shared/assert";
import type { PullRequest, PullRequestParseFailure } from "../../../shared/pull-request";
import type { PullRequestFailure } from "../../../shared/pull-request-ipc";
import type { RefetchFailure } from "../stores/pull-request";
import { gitFailureMessage } from "./git-failure-message";

// The sentences Review Pull Request… and the overview's Fetch new commits show, composed here from the codes main answers with —
// the rule every failure in the app follows (`lib/git-failure-message.ts`,
// `lib/review-open-failure-message.ts`). Each says what happened and, where there is one, what
// to do next; none of them guesses at a cause the code does not carry.

/** Why a pasted text names no pull request the dialog can act on. `number` is the dialog's own
 * case on top of the shared parse's two: `rvw emit --pr 12` can complete a bare number from the
 * checkout it runs in, but the dialog has no checkout yet — finding one is what the pull
 * request's `owner/repo` is *for* — so a number alone is refused with the spellings that work. */
export type PullRequestInputProblem = PullRequestParseFailure | "number";

export function pullRequestInputMessage(problem: PullRequestInputProblem): string {
  switch (problem) {
    case "number":
      return "A number alone does not say which repository — paste the pull request's address, or owner/repo#123.";
    case "notGitHub":
      return "Only pull requests on github.com can be reviewed here.";
    case "unparseable":
      return "That is not a pull request's address. Paste one like https://github.com/owner/repo/pull/123, or owner/repo#123.";
    default:
      return assertNever(problem);
  }
}

export function pullRequestFailureMessage(failure: PullRequestFailure): string {
  switch (failure.code) {
    case "git":
      return gitFailureMessage(failure.failure);
    case "noMatchingRemote":
      return `${failure.repo} has no remote for this pull request's repository, so the pull request cannot be fetched into it. Locate a checkout cloned from that repository, or add it as a remote.`;
    case "prNotFound":
      return "The repository has no pull request with that number.";
    case "baseNotFound":
      return `The repository has no branch named ${failure.base} to compare against. Correct the base and try again.`;
    case "worktreeDirty":
      return worktreeDirtyMessage(failure.path, failure.reason);
    case "worktreeOnBranch":
      return `${failure.path} has been switched to the branch ${failure.branch}, so it was left on it rather than moved to the pull request's new head. Switch it back to a detached HEAD, or remove it — the branch is kept.`;
    case "worktreeLocked":
      return worktreeLockedMessage(failure.path, failure.checkout, failure.reason);
    case "worktreePathTaken":
      return `${failure.path} already exists and is not a worktree of this checkout, so nothing was written there. Move it aside and try again.`;
    case "worktreeOpen":
      return "A tab is reading this worktree. Close that review first, then remove it.";
    case "notAWorktree":
      return `${failure.path} is not a worktree git can still remove. If it is no longer needed, delete the folder by hand.`;
    case "cloneTargetExists":
      return `${failure.path} already exists. Pick another folder, or locate that checkout instead.`;
    case "cancelled":
      return "Cancelled.";
    default:
      return assertNever(failure);
  }
}

/** The two kinds of work a worktree can hold, told apart because what to do about each
 * differs: files are committed, stashed or discarded; commits need a branch to live on. */
function worktreeDirtyMessage(path: string, reason: "uncommitted" | "commits"): string {
  switch (reason) {
    case "uncommitted":
      return `${path} has uncommitted or untracked changes, so it was left exactly as it is. Commit, stash or discard them there, then try again.`;
    case "commits":
      return `${path} has commits that are not on any branch, so it was left exactly as it is. Put them on a branch there (git branch <name>) if they are worth keeping, then try again.`;
  }
}

/** A worktree git holds locked, told apart by the lock's reason. `initializing` is the lock
 * `worktree add` holds while it writes the tree, so one still held is a checkout that never
 * finished: its files may be truncated, and the way out is to remove it. Any other lock — or a
 * bare one — was put there by someone on purpose (`git worktree lock`, say for a worktree on a
 * removable drive), and nothing about it says the tree is incomplete, so it is not the app's to
 * suggest deleting: the sentence says how to unlock it, and stops. The commands name the real
 * paths, quoted, and run from the checkout with `-C`, so each pastes into a terminal as it is —
 * the worktrees live under `~/Library/Application Support`, whose space a bare path would split. */
function worktreeLockedMessage(path: string, checkout: string, reason: string): string {
  if (reason === "initializing") {
    return `git has ${path} locked because a checkout into it never finished, so it was left alone — its files may be incomplete. If nothing in it is yours, remove it with: ${lockCommand(path, checkout, reason)}. Then try again.`;
  }
  return `git has ${path} locked${reason === "" ? "" : ` (${reason})`}, so it was left alone. If it no longer needs to be, unlock it with: ${lockCommand(path, checkout, reason)}. Then try again.`;
}

/** The command that clears a lock: unlock and remove for a checkout that never finished, unlock
 * alone for any other. */
function lockCommand(path: string, checkout: string, reason: string): string {
  const git = `git -C ${shellWord(checkout)} worktree`;
  const unlock = `${git} unlock ${shellWord(path)}`;
  return reason === "initializing"
    ? `${unlock} && ${git} remove --force ${shellWord(path)}`
    : unlock;
}

/** `word` as one POSIX shell word: single-quoted, with each `'` closed, escaped and reopened. */
function shellWord(word: string): string {
  return `'${word.replaceAll("'", "'\\''")}'`;
}

/** Why the overview's Fetch new commits did not fetch, as its moved callout draws it: what
 * happened (in warning ink), what to do next when there is something, and the worktree's path for
 * the tooltip. The callout sits in a 720px column of prose, where an absolute path under
 * `~/Library/Application Support` wrapped the sentence to three lines, so the sentence names the
 * worktree by its pull request and the path waits in the tooltip. A lock's command is the one
 * exception: it is the remedy, pasted into a terminal, so it carries its real paths. */
export type RefetchFailureWords = { problem: string; remedy: string | null; path: string | null };

export function refetchFailureWords(failure: RefetchFailure, pr: PullRequest): RefetchFailureWords {
  switch (failure.code) {
    case "flow":
      return flowRefetchWords(failure.failure, `worktree for #${pr.number}`);
    case "noCheckout":
      return {
        problem: "Reviewer no longer knows which checkout this pull request was fetched into.",
        remedy: "Fetch it again from File ▸ Review Pull Request….",
        path: null,
      };
    case "unexpected":
      return {
        problem: "Fetching failed unexpectedly.",
        remedy: "Try again. If it keeps failing, quit and reopen Reviewer.",
        path: null,
      };
    default:
      return assertNever(failure);
  }
}

/** The flow's failures a fetch into an existing worktree can meet, worded about `worktree` (`worktree
 * for #12`); the rest in the dialog's own sentence. */
function flowRefetchWords(failure: PullRequestFailure, worktree: string): RefetchFailureWords {
  const asDialogSays = (): RefetchFailureWords => ({
    problem: pullRequestFailureMessage(failure),
    remedy: null,
    path: null,
  });
  switch (failure.code) {
    case "worktreeDirty":
      return failure.reason === "uncommitted"
        ? {
            problem: `The ${worktree} has changes of yours, so Reviewer left it as it is.`,
            remedy: "Commit, stash or discard them there, then fetch again.",
            path: failure.path,
          }
        : {
            problem: `The ${worktree} has commits that are on no branch, so Reviewer left it as it is.`,
            remedy:
              "Put them on a branch there (git branch <name>) if they are worth keeping, then fetch again.",
            path: failure.path,
          };
    case "worktreeOnBranch":
      return {
        problem: `The ${worktree} was switched to the branch ${failure.branch}, so Reviewer left it there.`,
        remedy: "Switch it back to a detached HEAD, then fetch again. The branch is kept.",
        path: failure.path,
      };
    case "worktreeLocked":
      return failure.reason === "initializing"
        ? {
            problem: `git has the ${worktree} locked because a checkout into it never finished, so Reviewer left it alone.`,
            remedy: `If nothing in it is yours, remove it with: ${lockCommand(failure.path, failure.checkout, failure.reason)}. Then fetch again.`,
            path: failure.path,
          }
        : {
            problem: `git has the ${worktree} locked, so Reviewer left it alone.`,
            remedy: `If it no longer needs to be, unlock it with: ${lockCommand(failure.path, failure.checkout, failure.reason)}. Then fetch again.`,
            path: failure.path,
          };
    case "git":
    case "noMatchingRemote":
    case "prNotFound":
    case "baseNotFound":
    case "worktreePathTaken":
    case "worktreeOpen":
    case "notAWorktree":
    case "cloneTargetExists":
    case "cancelled":
      return asDialogSays();
    default:
      return assertNever(failure);
  }
}
