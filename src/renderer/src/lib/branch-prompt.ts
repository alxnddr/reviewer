export const BRANCH_PROMPT_PLACEHOLDERS = [
  "{repo}",
  "{branch}",
  "{checkout}",
  "{base}",
  "{head}",
  "{history}",
] as const;

const PLACEHOLDER = /\{(repo|branch|checkout|base|head|history)\}/gu;

type BranchPromptValues = Record<
  "repo" | "branch" | "checkout" | "base" | "head" | "history",
  string
>;

export function branchPromptFor(template: string, values: BranchPromptValues): string {
  return template.replaceAll(PLACEHOLDER, (_match, name: keyof BranchPromptValues) => values[name]);
}
