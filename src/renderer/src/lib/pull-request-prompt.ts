// The prompt the app hands the reader for their agent: the one template from Settings
// (`pullRequestPrompt`) with the pull request's facts written into it, for a first review and a
// re-review alike. What a re-review needs beyond a first review — the earlier findings and the
// commit the last review read — is in the history file `{history}` names
// (`main/pull-request/history.ts`), so one template serves both. Pure, so the rules are tested
// rather than eyeballed in a dialog:
//
// - **Exactly five placeholders**, `{pr}`, `{worktree}`, `{base}`, `{head}`, `{history}`. Anything
//   else in braces is the reader's own text and is left as written — a template that says
//   `{"severity": …}` to its agent must not lose its braces to a substitution it never asked for.
// - **One pass, no recursion.** Each placeholder is replaced by its value and the value is not
//   read again, so a worktree path that happened to contain `{head}` stays a path.
// - **Values are inserted literally.** The replacement is a function, never a replacement
//   string, because `String.replace` reads `$&` and `$1` inside a replacement *string* — and a
//   directory name may hold a `$`.
//
// `{pr}` is the pull request's URL (what `rvw emit --pr` reads unambiguously, and an address the
// agent can open), `{worktree}` the absolute path, `{base}` the base branch, `{head}` the full sha,
// and `{history}` where the history file was written for this prompt, or the phrase that says
// there is none when it could not be (`lib/prompt-history.ts` decides which). Every surface that
// hands a reader a prompt builds it through `promptFor`.

import { pullRequestUrl, type PullRequest } from "../../../shared/pull-request";

/** The placeholders a template may use, in the order the Settings row lists them. */
export const PROMPT_PLACEHOLDERS = ["{pr}", "{worktree}", "{base}", "{head}", "{history}"] as const;

export type PromptValues = {
  readonly pr: string;
  readonly worktree: string;
  readonly base: string;
  readonly head: string;
  /** The history file's path, or the phrase that says there is none. */
  readonly history: string;
};

/** The worktree's facts a prompt is built from. A `PreparedPullRequest` is one. */
export type PromptFacts = {
  readonly worktree: string;
  readonly base: string;
  readonly head: string;
};

const PLACEHOLDER = /\{(pr|worktree|base|head|history)\}/gu;

/** The value a placeholder name stands for in `values`. */
function valueOf(values: PromptValues, name: string): string | null {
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
    default:
      return null;
  }
}

/** `template` with every placeholder replaced by its value, in a single pass. */
export function expandPrompt(template: string, values: PromptValues): string {
  return template.replaceAll(PLACEHOLDER, (match, name: string) => valueOf(values, name) ?? match);
}

/** The prompt for `pr` from the worktree's facts. `history` is the value `lib/prompt-history.ts`
 * decided for `{history}`. */
export function promptFor(
  template: string,
  pr: PullRequest,
  facts: PromptFacts,
  history: string,
): string {
  return expandPrompt(template, {
    pr: pullRequestUrl(pr),
    worktree: facts.worktree,
    base: facts.base,
    head: facts.head,
    history,
  });
}

/** What one press asks beyond the template: the reader's focus (empty for none), and, for a whole
 * stack reviewed as one, its layers' numbers bottom first and the trunk it merges into. */
export type PressNotes = {
  readonly focus: string;
  readonly stack: {
    readonly position: number;
    readonly size: number;
    readonly trunk: string;
  } | null;
};

/** `prompt` with the press's notes after it, each its own paragraph, so they reach the agent
 * whatever the reader's template says. */
export function withPressNotes(prompt: string, notes: PressNotes): string {
  const parts = [prompt.trimEnd()];
  if (notes.stack !== null) {
    const { position, size, trunk } = notes.stack;
    parts.push(
      `This pull request is layer ${position} of a stack of ${size}. Review the stack as one change: every commit from ${trunk} up to this pull request's head, not only its own layer.`,
    );
  }
  const focus = notes.focus.trim();
  if (focus !== "") {
    parts.push(`The reader asks you to focus this review on:\n\n${focus}`);
  }
  return parts.join("\n\n");
}
