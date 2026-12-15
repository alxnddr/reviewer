import type { LocalRepo, PreparedLocalBranch } from "../../../shared/local-branches-ipc";

export const BRANCH_PROMPT_PLACEHOLDERS = [
  "{repo}",
  "{branch}",
  "{checkout}",
  "{base}",
  "{head}",
  "{history}",
] as const;

const PLACEHOLDER = /\{(repo|branch|checkout|base|head|history)\}/gu;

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
