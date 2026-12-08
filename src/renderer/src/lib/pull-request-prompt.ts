// The prompts the app hands the reader for their agent: Review Pull Request…'s, the template from
// Settings (`pullRequestPrompt`) with the prepared pull request's facts written into it, and the
// overview's re-review prompt (`pullRequestReReviewPrompt`), which adds the commit the last review
// read. Pure, so the rules are tested rather than eyeballed in a dialog:
//
// - **Exactly four placeholders**, `{pr}`, `{worktree}`, `{base}`, `{head}` — and a fifth,
//   `{since}`, in a re-review prompt only. Anything else in braces is the reader's own text and
//   is left as written — a template that says `{"severity": …}` to its agent must not lose its
//   braces to a substitution it never asked for, and a `{since}` typed into the first prompt,
//   which has no such commit, stays as typed.
// - **One pass, no recursion.** Each placeholder is replaced by its value and the value is not
//   read again, so a worktree path that happened to contain `{head}` stays a path.
// - **Values are inserted literally.** The replacement is a function, never a replacement
//   string, because `String.replace` reads `$&` and `$1` inside a replacement *string* — and a
//   directory name may hold a `$`.
//
// What the values are is decided by the two builders at the foot, one per kind of prompt, from
// the prepared pull request (`PreparedPullRequest`): `{pr}` the pull request's URL (what `rvw emit
// --pr` reads unambiguously, and an address the agent can open), `{worktree}` the absolute path,
// `{base}` the remote-tracking branch the fetch just updated (`origin/main`) in a first prompt and
// the branch GitHub says the pull request targets in a re-review, `{head}` the full sha. Every
// surface that hands a reader a prompt (the dialog, the overview's callout, the start screen's
// queue) builds it through `promptFor` or `reReviewPrompt`, so a value added to a prompt is added
// in one place for all of them.

import type { CommitSha } from "../../../shared/git";
import { pullRequestUrl, type PullRequest } from "../../../shared/pull-request";
import type { PreparedPullRequest } from "../../../shared/pull-request-ipc";

/** The placeholders a template may use, in the order the Settings row lists them. */
export const PROMPT_PLACEHOLDERS = ["{pr}", "{worktree}", "{base}", "{head}"] as const;

/** A re-review template's: the four, and the commit the last review read. */
export const RE_REVIEW_PROMPT_PLACEHOLDERS = [...PROMPT_PLACEHOLDERS, "{since}"] as const;

export type PromptValues = {
  readonly pr: string;
  readonly worktree: string;
  readonly base: string;
  readonly head: string;
};

/** A re-review's values: `since` is the full sha of the commit the last review read. */
export type ReReviewPromptValues = PromptValues & { readonly since: string };

const PLACEHOLDER = /\{(pr|worktree|base|head|since)\}/gu;

/** The value a placeholder name stands for in `values`, or null for one it has none for. */
function valueOf(values: PromptValues | ReReviewPromptValues, name: string): string | null {
  switch (name) {
    case "pr":
      return values.pr;
    case "worktree":
      return values.worktree;
    case "base":
      return values.base;
    case "head":
      return values.head;
    case "since":
      return "since" in values ? values.since : null;
    default:
      return null;
  }
}

/** `template` with every placeholder `values` has a value for replaced, in a single pass. */
export function expandPrompt(
  template: string,
  values: PromptValues | ReReviewPromptValues,
): string {
  return template.replaceAll(PLACEHOLDER, (match, name: string) => valueOf(values, name) ?? match);
}

/** A first review's prompt for a prepared pull request: the template with its four facts written
 * in. */
export function promptFor(
  template: string,
  pr: PullRequest,
  prepared: PreparedPullRequest,
): string {
  return expandPrompt(template, {
    pr: pullRequestUrl(pr),
    worktree: prepared.worktree,
    base: prepared.base,
    head: prepared.head,
  });
}

/** The re-review prompt: the reader's template with `{since}` the commit the last review read and
 * `{head}` the one the worktree stands on now. `{base}` is the branch GitHub says the pull
 * request targets: the worktree list does not keep the remote-tracking name the first prompt
 * had, and the default template does not use it. */
export function reReviewPrompt(
  template: string,
  pr: PullRequest,
  worktree: string,
  base: string,
  since: CommitSha,
  head: CommitSha,
): string {
  return expandPrompt(template, {
    pr: pullRequestUrl(pr),
    worktree,
    base,
    head,
    since,
  });
}
