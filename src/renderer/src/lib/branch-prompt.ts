import type { LocalRepo, PreparedLocalBranch } from "../../../shared/local-branches-ipc";

// The prompt for one of the reader's own branches: Settings' `branchPrompt` with the branch's
// facts written in, by the rules `shared/pull-request-prompt.ts` states for the pull request's
// (one pass, values inserted literally, any other braces left as the reader wrote them).

/** The placeholders the template may use, in the order the Settings row lists them. */
export const BRANCH_PROMPT_PLACEHOLDERS = [
  "{repo}",
  "{branch}",
  "{checkout}",
  "{base}",
  "{head}",
  "{history}",
] as const;

const PLACEHOLDER = /\{(repo|branch|checkout|base|head|history)\}/gu;

/** `template` filled for `branch` of `repo` as main prepared it; `history` is `{history}`'s value
 * (`shared/prompt-history.ts`'s `branchPromptHistory`). */
export function branchPromptFor(
  template: string,
  repo: Pick<LocalRepo, "name">,
  branch: string,
  prepared: Pick<PreparedLocalBranch, "checkout" | "base" | "head">,
  history: string,
): string {
  const values: Record<string, string> = {
    repo: repo.name,
    branch,
    checkout: prepared.checkout,
    base: prepared.base,
    head: prepared.head,
    history,
  };
  return template.replaceAll(PLACEHOLDER, (match, name: string) => values[name] ?? match);
}
