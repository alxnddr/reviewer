import { pullRequestUrl, type PullRequest } from "./pull-request";

export const PROMPT_PLACEHOLDERS = ["{pr}", "{worktree}", "{base}", "{head}", "{history}"] as const;

export type PromptValues = {
  readonly pr: string;
  readonly worktree: string;
  readonly base: string;
  readonly head: string;
  readonly history: string;
};

export type PromptFacts = {
  readonly worktree: string;
  readonly base: string;
  readonly head: string;
};

const PLACEHOLDER = /\{(pr|worktree|base|head|history)\}/gu;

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

export function expandPrompt(template: string, values: PromptValues): string {
  return template.replaceAll(PLACEHOLDER, (match, name: string) => valueOf(values, name) ?? match);
}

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

export type PressNotes = {
  readonly focus: string;
  readonly stack: {
    readonly position: number;
    readonly size: number;
    readonly trunk: string;
  } | null;
};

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
