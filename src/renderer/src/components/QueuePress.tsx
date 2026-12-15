import { useEffect, useRef, useState, type ReactElement } from "react";
import { pullRequestUrl, type PullRequest } from "../../../shared/pull-request";
import type { QueueRow } from "../../../shared/review-queue";
import { CheckoutSheet } from "@/components/CheckoutSheet";
import { copiesPrompt, pressPlan } from "@/lib/agent-command-press";
import { StackHeader, type StackChoice } from "@/components/ReviewFocus";
import { pressReview, type PressInput } from "@/lib/review-press";
import { stackPress, type QueueAction, type QueueStackGroup } from "@/lib/review-queue";
import { useAgentCommandStore } from "@/stores/agent-command";
import { refetchKey, usePullRequestStore, validBase } from "@/stores/pull-request";
import { useReviewQueueStore, type RowOutcome } from "@/stores/review-queue";

type PressOptions = Pick<PressInput, "focus" | "stack" | "copies"> & { base?: string };

type RowPress = (row: QueueRow, action: QueueAction, options?: PressOptions) => Promise<void>;

type StackLayersPress = (
  layers: readonly { row: QueueRow; action: QueueAction }[],
  focus: string,
) => Promise<void>;

export function useRowPress(login: string): [RowPress, StackLayersPress, ReactElement] {
  const setOutcome = useReviewQueueStore((state) => state.setOutcome);
  const [asking, setAsking] = useState<{ pr: PullRequest; retry: () => void } | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const run = async (
    row: QueueRow,
    action: QueueAction,
    options: PressOptions,
  ): Promise<"done" | "noCheckout"> => {
    const pr = row.item.pullRequest;
    const key = refetchKey(pr);
    const settle = (outcome: RowOutcome | null): void => setOutcome(login, key, outcome);
    const base = validBase(options.base ?? row.item.base ?? "");
    if (base === null) {
      openInDialog(pr);
      return "done";
    }
    settle(null);
    const result = await pressReview(
      {
        pr,
        action,
        base,
        title: row.item.title,
        author: row.item.author,
        focus: options.focus ?? "",
        stack: options.stack ?? null,
        copies: options.copies ?? true,
      },
      () => settle({ kind: "preparing" }),
    );
    switch (result.kind) {
      case "waits":
        settle(null);
        return "done";
      case "failed":
        if (result.failure.code === "noCheckout") {
          settle(null);
          return "noCheckout";
        }
        settle({ kind: "failed", failure: result.failure });
        return "done";
      case "prompt": {
        const outcome = { ...result, kind: "prompt", onClipboard: false } as const;
        settle(outcome);
        // A prompt that lands after the start tab is gone must not overwrite the clipboard.
        if (copiesPrompt(result.command) && options.copies !== false && mounted.current) {
          navigator.clipboard.writeText(result.prompt).then(
            () => settle({ ...outcome, onClipboard: true }),
            () => {},
          );
        }
        return "done";
      }
    }
  };

  const press: RowPress = async (row, action, options = {}) => {
    if ((await run(row, action, options)) === "noCheckout") {
      setAsking({ pr: row.item.pullRequest, retry: () => void press(row, action, options) });
    }
  };

  const pressLayers: StackLayersPress = async (layers, focus) => {
    // Sequential: main fetches one pull request at a time, and copying several prompts would keep only the last.
    const copies = layers.length === 1;
    for (const [index, { row, action }] of layers.entries()) {
      if ((await run(row, action, { focus, copies })) === "noCheckout") {
        setAsking({
          pr: row.item.pullRequest,
          retry: () => void pressLayers(layers.slice(index), focus),
        });
        return;
      }
    }
  };

  const sheet = (
    <CheckoutSheet
      pr={asking?.pr ?? null}
      onClose={() => setAsking(null)}
      onFound={() => {
        if (asking !== null) {
          setAsking(null);
          asking.retry();
        }
      }}
    />
  );
  return [press, pressLayers, sheet];
}

export function StackGroupView({
  group,
  drawRow,
  onPress,
}: {
  group: QueueStackGroup;
  drawRow: (row: QueueRow) => ReactElement;
  onPress: (choice: StackChoice, focus: string) => Promise<void>;
}): ReactElement {
  const [busy, setBusy] = useState(false);
  const runs = pressPlan(useAgentCommandStore((state) => state.status)).kind === "run";
  const waits = usePullRequestStore(
    (state) => state.refetch?.phase === "fetching" || state.busy !== null,
  );
  return (
    <div className="-mx-2.5 my-1 rounded-lg border border-border px-2.5 pb-0.5">
      <StackHeader
        group={group}
        press={stackPress(group)}
        runs={runs}
        busy={busy}
        waits={!busy && waits}
        onPress={(choice, focus) => {
          setBusy(true);
          void onPress(choice, focus).finally(() => setBusy(false));
        }}
      />
      {group.rows.map((row) => drawRow(row))}
    </div>
  );
}

export function openInDialog(pr: PullRequest): void {
  const dialog = usePullRequestStore.getState();
  dialog.openDialog();
  dialog.setInput(pullRequestUrl(pr));
  void dialog.locate(pr);
}

type GroupPresses = {
  press: RowPress;
  pressStack: StackLayersPress;
  unmark: (pr: PullRequest) => void;
};

export function pressStackGroup(
  group: QueueStackGroup,
  choice: StackChoice,
  focus: string,
  { press, pressStack, unmark }: GroupPresses,
): Promise<void> {
  const plan = stackPress(group);
  if (plan === null) {
    return Promise.resolve();
  }
  for (const row of group.rows) {
    unmark(row.item.pullRequest);
  }
  if (choice === "whole" && plan.whole !== null) {
    const { top, trunk, position, size } = plan.whole;
    return press(top, { kind: "review" }, { focus, base: trunk, stack: { position, size } });
  }
  return pressStack(plan.each, focus);
}
