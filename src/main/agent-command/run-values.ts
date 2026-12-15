import { basename } from "node:path";
import {
  branchCommandLabel,
  commandLabel,
  type CommandValueName,
  type CommandVariable,
} from "../../shared/agent-command";
import type { CommandRunRequest, CommandTarget } from "../../shared/agent-command-ipc";
import { pullRequestUrl } from "../../shared/pull-request";
import { withoutUnshowable } from "../../shared/unshowable";

type TargetValues = Pick<Record<CommandValueName, string>, "label" | "pr">;

export type RunPlaces = { worktree: string; promptFile: string; history: string };

function targetValues(target: CommandTarget): TargetValues {
  switch (target.kind) {
    case "pullRequest":
      return {
        label: commandLabel(target.pullRequest),
        pr: pullRequestUrl(target.pullRequest),
      };
    case "branch":
      return { label: branchCommandLabel(basename(target.repo), target.branch), pr: "" };
  }
}

export function commandValues(
  request: CommandRunRequest,
  places: RunPlaces,
): Record<CommandValueName, string> {
  return {
    worktree: places.worktree,
    prompt_file: places.promptFile,
    prompt: request.prompt,
    title: withoutUnshowable(request.title),
    ...targetValues(request.target),
    base: request.base,
    head: request.head,
    since: request.kind === "reReview" ? request.since : "",
    history: places.history,
    author: withoutUnshowable(request.author ?? ""),
    kind: request.kind === "reReview" ? "re-review" : "review",
    focus: request.focus,
  };
}

export function asVariables(
  values: Record<CommandValueName, string>,
): Record<CommandVariable, string> {
  return {
    REVIEWER_WORKTREE: values.worktree,
    REVIEWER_PROMPT_FILE: values.prompt_file,
    REVIEWER_PROMPT: values.prompt,
    REVIEWER_TITLE: values.title,
    REVIEWER_LABEL: values.label,
    REVIEWER_PR: values.pr,
    REVIEWER_BASE: values.base,
    REVIEWER_HEAD: values.head,
    REVIEWER_SINCE: values.since,
    REVIEWER_HISTORY: values.history,
    REVIEWER_AUTHOR: values.author,
    REVIEWER_KIND: values.kind,
    REVIEWER_FOCUS: values.focus,
  };
}
