import { parsePullRequestArg, type PullRequest } from "../../../shared/pull-request";
import type { PullRequestInputProblem } from "./pull-request-failure-message";

export type PullRequestInput =
  | { kind: "empty" }
  | { kind: "pullRequest"; pullRequest: PullRequest }
  | { kind: "problem"; problem: PullRequestInputProblem };

export function readPullRequestInput(text: string): PullRequestInput {
  if (text.trim() === "") {
    return { kind: "empty" };
  }
  const parsed = parsePullRequestArg(text);
  if (!parsed.ok) {
    return { kind: "problem", problem: parsed.reason };
  }
  return parsed.arg.kind === "number"
    ? { kind: "problem", problem: "number" }
    : { kind: "pullRequest", pullRequest: parsed.arg.pullRequest };
}
