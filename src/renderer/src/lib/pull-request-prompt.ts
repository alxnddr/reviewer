// The prompts the app hands the reader for their agent: Review Pull Request…'s, the template from
// Settings (`pullRequestPrompt`) with the prepared pull request's facts written into it, and the
// overview's re-review prompt (`pullRequestReReviewPrompt`), which adds the commit the last review
// read. Pure, so the rules are tested rather than eyeballed in a dialog:
//
// - **Exactly five placeholders**, `{pr}`, `{worktree}`, `{base}`, `{head}`, `{history}` — and a
//   sixth, `{since}`, in a re-review prompt only. Anything else in braces is the reader's own text
//   and is left as written — a template that says `{"severity": …}` to its agent must not lose its
//   braces to a substitution it never asked for, and a `{since}` typed into the first prompt,
//   which has no such commit, stays as typed. A template that names a placeholder nowhere is
//   untouched by it: a reader's own template from before `{history}` existed expands exactly as
//   it did.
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
// the branch GitHub says the pull request targets in a re-review, `{head}` the full sha, and
// `{history}` where the pull request's history file was written for this prompt
// (`main/pull-request/history.ts`), or the phrase that says there is none when it could not be
// (`lib/prompt-history.ts` decides which). Every
// surface that hands a reader a prompt (the dialog, the overview's callout, the start screen's
// queue) builds it through `promptFor` or `reReviewPrompt`, so a value added to a prompt is added
// in one place for all of them.

import type { CommitSha } from "../../../shared/git";
import { pullRequestUrl, type PullRequest } from "../../../shared/pull-request";
import type { PreparedPullRequest } from "../../../shared/pull-request-ipc";

/** The placeholders a template may use, in the order the Settings row lists them. */
export const PROMPT_PLACEHOLDERS = ["{pr}", "{worktree}", "{base}", "{head}", "{history}"] as const;

/** A re-review template's: the five, and the commit the last review read. */
export const RE_REVIEW_PROMPT_PLACEHOLDERS = [...PROMPT_PLACEHOLDERS, "{since}"] as const;

export type PromptValues = {
  readonly pr: string;
  readonly worktree: string;
  readonly base: string;
  readonly head: string;
  /** The history file's path, or the phrase that says there is none. */
  readonly history: string;
};

/** A re-review's values: `since` is the full sha of the commit the last review read. */
export type ReReviewPromptValues = PromptValues & { readonly since: string };

const PLACEHOLDER = /\{(pr|worktree|base|head|history|since)\}/gu;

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
    case "history":
      return values.history;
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

/** A first review's prompt for a prepared pull request: the template with its five facts written
 * in. `history` is the value `lib/prompt-history.ts` decided for `{history}`. */
export function promptFor(
  template: string,
  pr: PullRequest,
  prepared: PreparedPullRequest,
  history: string,
): string {
  return expandPrompt(template, {
    pr: pullRequestUrl(pr),
    worktree: prepared.worktree,
    base: prepared.base,
    head: prepared.head,
    history,
  });
}

/** What a re-review prompt is built from, besides its template and pull request. */
export type ReReviewFacts = {
  /** The worktree's path. */
  readonly worktree: string;
  /** The branch GitHub says the pull request targets. */
  readonly base: string;
  /** The commit the last review read. */
  readonly since: CommitSha;
  /** The commit the worktree stands on now. */
  readonly head: CommitSha;
  /** The value `lib/prompt-history.ts` decided for `{history}`. */
  readonly history: string;
};

/** The re-review prompt: the reader's template with `{since}` the commit the last review read and
 * `{head}` the one the worktree stands on now. `{base}` is the branch GitHub says the pull
 * request targets: the worktree list does not keep the remote-tracking name the first prompt
 * had, and the default template does not use it. Named facts rather than positional ones, because
 * `since` and `head` are both a sha and swapping them would still compile. */
export function reReviewPrompt(template: string, pr: PullRequest, facts: ReReviewFacts): string {
  return expandPrompt(template, { pr: pullRequestUrl(pr), ...facts });
}
