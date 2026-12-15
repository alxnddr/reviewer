import type { PastedPullRequest } from "@/lib/pasted-pull-request";
import { useEffect, useMemo, useRef } from "react";
import type { CommandRun } from "../../../shared/agent-command-ipc";
import { splitArchived } from "../../../shared/archive";
import { branchRows, type BranchRow } from "../../../shared/local-branches";
import { localBranchKey, type LocalBranch } from "../../../shared/local-branches-ipc";
import { autoPress, type AutoStart } from "../../../shared/auto-review";
import { pullRequestKey, samePullRequest, type PullRequest } from "../../../shared/pull-request";
import {
  queueRows,
  type QueuePress,
  type QueueRow,
  type QueueRun,
} from "../../../shared/review-queue";
import { FOCUS_REFRESH_MS } from "@/lib/focus-refresh";
import { pastedPullRequest, readStartField } from "@/lib/pasted-pull-request";
import { runFor, runForTarget, runIsOut, useAgentCommandStore } from "@/stores/agent-command";
import { useLocalBranchesStore } from "@/stores/local-branches";
import { usePullRequestFactsStore } from "@/stores/pull-request-facts";
import { useRecentReviewsStore } from "@/stores/recent-reviews";
import { useReviewStore } from "@/stores/review";
import { useQueueWatchStore } from "@/stores/queue-watch";
import { queueFor, useReviewQueueStore } from "@/stores/review-queue";

type StartQueue = {
  queue: ReturnType<typeof queueFor>;
  rows: QueueRow[];
  archivedRows: QueueRow[];
};

type StartBranches = { branches: BranchRow[]; archivedBranches: BranchRow[] };

type PastedInput = { query: string; login: string | null; rows: QueueRow[]; now: Date };

type StartPasted = { pastedPr: PullRequest | null; pasted: PastedPullRequest | null };

export function useStartQueue(login: string | null, now: Date): StartQueue {
  const booted = useReviewStore((state) => state.boot === "ready");
  const reviews = useRecentReviewsStore((state) => state.reviews);
  const loadQueue = useReviewQueueStore((state) => state.load);
  const entry = useReviewQueueStore((state) => state.entry);
  const presses = useReviewQueueStore((state) => state.presses);
  const autoStart = useQueueWatchStore((state) => state.auto?.last ?? null);
  const runs = useAgentCommandStore((state) => state.runs);
  const unasked = login !== null && queueFor(entry, login) === null;
  useEffect(() => {
    if (booted && login !== null) {
      void loadQueue(login);
    }
  }, [booted, login, unasked, loadQueue]);
  const queue = login === null ? null : queueFor(entry, login);
  const answer = queue?.phase === "loaded" ? queue.value : null;
  const [rows, archivedRows] = useMemo(() => {
    if (answer === null) {
      return [[], []];
    }
    const items = splitArchived(answer.items);
    const rowsOf = (part: typeof answer.items): QueueRow[] =>
      queueRows({ ...answer, items: part }, reviews, {
        pressOf: (pr) =>
          newestPress(presses[pullRequestKey(pr)] ?? null, autoPressFor(autoStart, pr)),
        runOf: (pr) => queueRun(runs, pr),
        now: now.getTime(),
      });
    return [rowsOf(items.shown), rowsOf(items.archived)];
  }, [answer, reviews, presses, autoStart, runs, now]);
  return { queue, rows, archivedRows };
}

export function useStartBranches(sessionCount: number, now: Date): StartBranches {
  const reviews = useRecentReviewsStore((state) => state.reviews);
  const presses = useReviewQueueStore((state) => state.presses);
  const runs = useAgentCommandStore((state) => state.runs);
  const loadBranches = useLocalBranchesStore((state) => state.load);
  const refreshBranches = useLocalBranchesStore((state) => state.refresh);
  const branchScan = useLocalBranchesStore((state) => state.scan);
  const arrivals = useRef<number | null>(null);
  useEffect(() => {
    if (arrivals.current === null) {
      void loadBranches();
    } else if (arrivals.current !== sessionCount) {
      void refreshBranches();
    }
    arrivals.current = sessionCount;
  }, [sessionCount, loadBranches, refreshBranches]);
  const [branches, archivedBranches] = useMemo(() => {
    if (branchScan.phase !== "loaded") {
      return [[], []];
    }
    const scan = branchScan.value;
    const split = splitArchived(scan.branches);
    const rowsOf = (part: LocalBranch[]): BranchRow[] =>
      branchRows({ ...scan, branches: part }, reviews, {
        pressOf: (branch) => presses[localBranchKey(branch.repo, branch.name)] ?? null,
        runOf: (branch) => branchRun(runs, branch),
        now: now.getTime(),
      });
    return [rowsOf(split.shown), rowsOf(split.archived)];
  }, [branchScan, reviews, presses, runs, now]);
  return { branches, archivedBranches };
}

export function usePastedPullRequest({ query, login, rows, now }: PastedInput): StartPasted {
  const reviews = useRecentReviewsStore((state) => state.reviews);
  const presses = useReviewQueueStore((state) => state.presses);
  const runs = useAgentCommandStore((state) => state.runs);
  const field = useMemo(() => readStartField(query), [query]);
  const pastedPr = field.kind === "pullRequest" ? field.pr : null;
  const loadFacts = usePullRequestFactsStore((state) => state.load);
  const refreshFacts = usePullRequestFactsStore((state) => state.refresh);
  const pastedInfo = usePullRequestFactsStore((state) =>
    pastedPr === null ? null : (state.facts[pullRequestKey(pastedPr)]?.info ?? null),
  );
  useEffect(() => {
    if (login === null || pastedPr === null) {
      return;
    }
    const info = usePullRequestFactsStore.getState().facts[pullRequestKey(pastedPr)]?.info;
    if (info?.phase === "loaded" && Date.now() - info.fetchedAt >= FOCUS_REFRESH_MS) {
      void refreshFacts(pastedPr, null);
    } else {
      void loadFacts(pastedPr);
    }
  }, [login, pastedPr, loadFacts, refreshFacts]);
  const pasted = useMemo(
    () =>
      pastedPr === null
        ? null
        : pastedPullRequest(pastedPr, {
            connected: login !== null,
            rows,
            info: pastedInfo,
            recents: reviews,
            press: presses[pullRequestKey(pastedPr)] ?? null,
            run: queueRun(runs, pastedPr),
            now: now.getTime(),
          }),
    [pastedPr, login, rows, pastedInfo, reviews, presses, runs, now],
  );
  return { pastedPr, pasted };
}

function autoPressFor(start: AutoStart | null, pr: PullRequest): QueuePress | null {
  return start !== null && samePullRequest(start.pullRequest, pr) ? autoPress(start) : null;
}

function newestPress(mine: QueuePress | null, main: QueuePress | null): QueuePress | null {
  if (mine === null || main === null) {
    return mine ?? main;
  }
  return main.at > mine.at ? main : mine;
}

function queueRun(runs: Readonly<Record<string, CommandRun>>, pr: PullRequest): QueueRun | null {
  const run = runFor(runs, pr);
  return run === null ? null : { startedAt: Date.parse(run.startedAt), ended: !runIsOut(run) };
}

function branchRun(
  runs: Readonly<Record<string, CommandRun>>,
  branch: LocalBranch,
): QueueRun | null {
  const run = runForTarget(runs, { kind: "branch", repo: branch.repo, branch: branch.name });
  return run === null ? null : { startedAt: Date.parse(run.startedAt), ended: !runIsOut(run) };
}
