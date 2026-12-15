import { pullRequestKey, type PullRequest } from "../../../shared/pull-request";
import type { PullRequestBase } from "../../../shared/pull-request-ipc";
import { useAgentCommandStore, type PressCommand } from "../stores/agent-command";
import { promptHistoryFor, usePullRequestStore, type RefetchFailure } from "../stores/pull-request";
import { useReviewStore } from "../stores/review";
import { useReviewQueueStore } from "../stores/review-queue";
import { useSettingsStore } from "../stores/settings";
import { pressCommand, pressPlan, runRequest } from "./agent-command-press";
import { withPressNotes } from "../../../shared/pull-request-prompt";
import { queuePrompt, type QueueAction } from "./review-queue";

export type PressInput = {
  pr: PullRequest;
  action: QueueAction;
  base: PullRequestBase;
  title: string;
  author: string | null;
  focus?: string;
  stack?: { position: number; size: number } | null;
  copies?: boolean;
};

export type PressResult =
  | { kind: "waits" }
  | { kind: "failed"; failure: RefetchFailure }
  | { kind: "prompt"; prompt: string; historyNotice: string | null; command: PressCommand };

export async function pressReview(
  input: PressInput,
  preparing: () => void = () => {},
): Promise<PressResult> {
  const { pr, action, base } = input;
  const answer = await usePullRequestStore.getState().fetchNewCommits(pr, base);
  switch (answer.kind) {
    case "waits":
      return answer;
    case "failed":
      return answer;
    case "fetched":
      break;
  }
  const prepared = answer.prepared;
  void useReviewStore.getState().refreshPullRequestHeads(pr);
  preparing();
  const history = await promptHistoryFor(pr);
  const focus = (input.focus ?? "").trim();
  const stack = input.stack ?? null;
  const prompt = withPressNotes(
    queuePrompt(
      pr,
      prepared,
      history.value,
      useSettingsStore.getState().resolved.pullRequestPrompt,
    ),
    { focus, stack: stack === null ? null : { ...stack, trunk: base } },
  );
  const commands = useAgentCommandStore.getState();
  const at = Date.now();
  const command = await pressCommand(
    pressPlan(commands.status),
    runRequest({ ...input, head: prepared.head, prompt, focus }),
    commands.run,
  );
  if (handsTheAgentWork(command) && (command.kind !== "none" || input.copies !== false)) {
    useReviewQueueStore
      .getState()
      .recordPress(pullRequestKey(pr), { head: prepared.head, at, action });
  }
  return { kind: "prompt", prompt, historyNotice: history.notice, command };
}

export function handsTheAgentWork(command: PressCommand): boolean {
  switch (command.kind) {
    case "none":
    case "started":
      return true;
    case "refused":
      return false;
  }
}
