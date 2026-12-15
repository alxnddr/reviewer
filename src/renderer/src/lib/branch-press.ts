import type { CommandRunRequest } from "../../../shared/agent-command-ipc";
import { TITLE_MAX } from "../../../shared/github-ipc";
import {
  localBranchKey,
  type LocalBranch,
  type LocalPrepareFailure,
  type LocalPrepareResponse,
  type LocalRepo,
  type PreparedLocalBranch,
} from "../../../shared/local-branches-ipc";
import type { QueuePressAction } from "../../../shared/review-queue";
import { useAgentCommandStore, type PressCommand } from "../stores/agent-command";
import { useReviewQueueStore } from "../stores/review-queue";
import { useSettingsStore } from "../stores/settings";
import { pressCommand, pressPlan } from "./agent-command-press";
import { branchPromptFor } from "./branch-prompt";
import { branchPromptHistory } from "../../../shared/prompt-history";
import { withPressNotes } from "../../../shared/pull-request-prompt";
import { handsTheAgentWork } from "./review-press";

type BranchPressInput = {
  branch: LocalBranch;
  repo: LocalRepo;
  action: QueuePressAction;
  focus: string;
};

type BranchPressResult =
  | { kind: "failed"; failure: LocalPrepareFailure | { code: "unexpected" } }
  | { kind: "prompt"; prompt: string; historyNotice: string | null; command: PressCommand };

export async function pressBranch(input: BranchPressInput): Promise<BranchPressResult> {
  const { branch, repo, action } = input;
  const bridge = window.reviewer;
  if (!bridge) {
    return { kind: "failed", failure: { code: "unexpected" } };
  }
  let answer: LocalPrepareResponse;
  try {
    answer = await bridge.prepareLocalBranch({ repo: branch.repo, branch: branch.name });
  } catch (error) {
    console.error("Making the branch ready failed:", error);
    return { kind: "failed", failure: { code: "unexpected" } };
  }
  if (!answer.ok) {
    return { kind: "failed", failure: answer.failure };
  }
  const prepared = answer.value;
  const history = branchPromptHistory(prepared.history);
  const focus = input.focus.trim();
  const prompt = withPressNotes(
    branchPromptFor(useSettingsStore.getState().resolved.branchPrompt, {
      repo: repo.name,
      branch: branch.name,
      checkout: prepared.checkout,
      base: prepared.base,
      head: prepared.head,
      history: history.value,
    }),
    { focus, stack: null },
  );
  const commands = useAgentCommandStore.getState();
  const at = Date.now();
  const command = await pressCommand(
    pressPlan(commands.status),
    branchRunRequest({ branch, prepared, action, prompt, focus }),
    commands.run,
  );
  if (handsTheAgentWork(command)) {
    useReviewQueueStore
      .getState()
      .recordPress(localBranchKey(branch.repo, branch.name), { head: prepared.head, at, action });
  }
  return { kind: "prompt", prompt, historyNotice: history.notice, command };
}

function branchRunRequest({
  branch,
  prepared,
  action,
  prompt,
  focus,
}: {
  branch: LocalBranch;
  prepared: PreparedLocalBranch;
  action: QueuePressAction;
  prompt: string;
  focus: string;
}): CommandRunRequest {
  const base = {
    target: { kind: "branch", repo: branch.repo, branch: branch.name } as const,
    base: prepared.base,
    head: prepared.head,
    title: branch.name.slice(0, TITLE_MAX),
    author: null,
    prompt,
    focus,
  };
  switch (action.kind) {
    case "review":
      return { ...base, kind: "review" };
    case "reReview":
      return { ...base, kind: "reReview", since: action.since };
  }
}
