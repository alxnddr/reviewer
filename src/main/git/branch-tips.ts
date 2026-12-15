import { BranchName, CommitSha, type GitResult } from "../../shared/git";
import { failure, runGit } from "./failure";
import type { GitRunner } from "./runner";

export type BranchTip = {
  name: BranchName;
  tip: CommitSha;
  committedAt: string;
  authorEmail: string;
};

const TIP_SEPARATOR = "\u0000";

export async function listBranchTips(
  runner: GitRunner,
  repoPath: string,
): Promise<GitResult<BranchTip[]>> {
  const result = await runGit(runner, {
    cwd: repoPath,
    subcommand: "for-each-ref",
    args: [
      "--sort=-committerdate",
      "--format=%(refname)%00%(objectname)%00%(committerdate:iso-strict)%00%(authoremail)",
      "refs/heads",
    ],
  });
  if (!result.ok) return result;
  const tips: BranchTip[] = [];
  for (const line of result.value.split("\n")) {
    const [ref, sha, committedAt, email] = line.split(TIP_SEPARATOR);
    const name = BranchName.safeParse(ref?.replace(/^refs\/heads\//u, ""));
    const tip = CommitSha.safeParse(sha);
    if (name.success && tip.success && committedAt !== undefined && email !== undefined) {
      tips.push({
        name: name.data,
        tip: tip.data,
        committedAt,
        authorEmail: email.replace(/^<(.*)>$/u, "$1"),
      });
    }
  }
  return { ok: true, value: tips };
}

export async function commitsAhead(
  runner: GitRunner,
  repoPath: string,
  base: string,
  head: string,
): Promise<GitResult<number>> {
  const result = await runGit(runner, {
    cwd: repoPath,
    subcommand: "rev-list",
    args: ["--count", `${base}..${head}`],
  });
  if (!result.ok) return result;
  const count = Number(result.value.trim());
  return Number.isSafeInteger(count) ? { ok: true, value: count } : failure({ code: "unexpected" });
}
