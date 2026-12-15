import type { PullRequestHistoryResponse } from "./pull-request-ipc";

export const NO_HISTORY =
  "no file to read: Reviewer could not write the pull request's history this time";

export const HISTORY_NOT_WRITTEN =
  "Reviewer could not write the pull request's history, so the prompt names none.";

export type PromptHistory = {
  readonly value: string;
  readonly notice: string | null;
};

export function promptHistory(answer: PullRequestHistoryResponse): PromptHistory {
  if (answer.ok) {
    switch (answer.conversation) {
      case "read":
      case "unavailable":
        return { value: answer.path, notice: null };
    }
  }
  switch (answer.failure.code) {
    case "writeFailed":
    case "unexpected":
      return { value: NO_HISTORY, notice: HISTORY_NOT_WRITTEN };
  }
}

export const NO_BRANCH_HISTORY =
  "no file to read: Reviewer could not write the branch's history this time";

export const BRANCH_HISTORY_NOT_WRITTEN =
  "Reviewer could not write the branch's history, so the prompt names none.";

export function branchPromptHistory(path: string | null): PromptHistory {
  return path === null
    ? { value: NO_BRANCH_HISTORY, notice: BRANCH_HISTORY_NOT_WRITTEN }
    : { value: path, notice: null };
}
