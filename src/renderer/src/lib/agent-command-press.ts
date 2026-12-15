import type { AgentCommandStatus, CommandRunRequest } from "../../../shared/agent-command-ipc";
import type { CommitSha } from "../../../shared/git";
import { TITLE_MAX } from "../../../shared/github-ipc";
import type { PullRequest } from "../../../shared/pull-request";
import type { PullRequestBase } from "../../../shared/pull-request-ipc";
import { useAgentCommandStore, type PressCommand, type RunAnswer } from "../stores/agent-command";
import { runTarget, type RunTarget } from "./agent-command-words";
import type { QueueAction } from "./review-queue";

export type PressPlan = { kind: "copy" } | ({ kind: "run" } & RunTarget);

export function pressPlan(status: AgentCommandStatus | null): PressPlan {
  if (status === null || status.command === null || status.off !== null) {
    return { kind: "copy" };
  }
  return { kind: "run", ...runTarget(status) };
}

export function usePressPlan(): PressPlan {
  return pressPlan(useAgentCommandStore((state) => state.status));
}

export async function pressCommand(
  plan: PressPlan,
  request: CommandRunRequest,
  run: (request: CommandRunRequest) => Promise<RunAnswer>,
): Promise<PressCommand> {
  if (plan.kind === "copy") {
    return { kind: "none" };
  }
  const answer = await run(request);
  return answer.ok ? { kind: "started" } : { kind: "refused", code: answer.code };
}

export function copiesPrompt(command: PressCommand): boolean {
  switch (command.kind) {
    case "none":
    case "refused":
      return true;
    case "started":
      return false;
  }
}

type RunFacts = {
  pr: PullRequest;
  action: QueueAction;
  base: PullRequestBase;
  head: CommitSha;
  title: string;
  author: string | null;
  prompt: string;
  focus: string;
};

export function runRequest(facts: RunFacts): CommandRunRequest {
  const base = {
    target: { kind: "pullRequest", pullRequest: facts.pr } as const,
    base: facts.base,
    head: facts.head,
    title: facts.title.slice(0, TITLE_MAX),
    author: facts.author === null || facts.author === "" ? null : facts.author,
    prompt: facts.prompt,
    focus: facts.focus,
  };
  switch (facts.action.kind) {
    case "review":
      return { ...base, kind: "review" };
    case "reReview":
      return { ...base, kind: "reReview", since: facts.action.since };
  }
}
