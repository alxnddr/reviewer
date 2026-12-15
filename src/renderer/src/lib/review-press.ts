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

// One press of Review or Re-review, wherever it is pressed (a start tab row, the Summary's
// moved callout): fetch the pull request into its worktree, write its history, build the prompt,
// then run the reader's command or leave the prompt for the caller to copy. The press is recorded
// per pull request so the row reads "Your agent is reviewing" until a review of that head arrives
// or the run it started ends.

export type PressInput = {
  pr: PullRequest;
  action: QueueAction;
  base: PullRequestBase;
  title: string;
  author: string | null;
  /** What the reader asked this press to look hardest at; empty or absent for nothing. */
  focus?: string;
  /** Set when the press reviews a whole stack as one: `pr` is its top layer and `base` its trunk. */
  stack?: { position: number; size: number } | null;
  /** False when the prompt is left on its row to copy rather than copied, as for each layer of a
   * stack pressed at once: with no command, nothing has gone to an agent yet. */
  copies?: boolean;
};

export type PressResult =
  /** Another fetch or the dialog is running; the button said so before the click. */
  | { kind: "waits" }
  | { kind: "failed"; failure: RefetchFailure }
  | { kind: "prompt"; prompt: string; historyNotice: string | null; command: PressCommand };

/** Runs one press. `preparing` is called once the fetch is done and the history is being
 * written, for a button that says so. */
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
  // An open review of this pull request now has a newer head to warn about.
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
  // The plan as the press lands, not as the button drew it: a command removed meanwhile is a copy.
  const commands = useAgentCommandStore.getState();
  // Taken before the run starts, so the stage can tell this press's run from an earlier one.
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

/** Whether a press set an agent to work: the reader's command started, or there was none and the
 * prompt is theirs to paste. A refused run started nothing, so the row keeps offering the press. */
export function handsTheAgentWork(command: PressCommand): boolean {
  switch (command.kind) {
    case "none":
    case "started":
      return true;
    case "refused":
      return false;
  }
}
