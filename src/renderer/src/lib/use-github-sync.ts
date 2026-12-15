import { pullRequestKey } from "../../../shared/pull-request";
import { useEffect } from "react";
import { connectedLogin } from "../../../shared/github-posting";
import { shouldRefreshOnFocus, shouldRefreshQueueOnFocus } from "@/lib/focus-refresh";
import { readerFor } from "@/lib/github-connection";
import { rereadGitHubSignIn } from "@/stores/github-recheck";
import { startStopFor } from "@/lib/queue-watch-visit";
import { useAgentCommandStore } from "@/stores/agent-command";
import { useGitHubStore } from "@/stores/github";
import { usePullRequestFactsStore } from "@/stores/pull-request-facts";
import { useQueueWatchStore } from "@/stores/queue-watch";
import { useRecentReviewsStore } from "@/stores/recent-reviews";
import { useReviewQueueStore } from "@/stores/review-queue";
import { selectActiveSlice, useReviewStore } from "@/stores/review";

function refreshOnFocus(): void {
  const review = useReviewStore.getState();
  const origin = selectActiveSlice(review)?.reviewOrigin ?? null;
  const pr = origin?.pr ?? null;
  const github = useGitHubStore.getState();
  void rereadGitHubSignIn(pr);
  const login = connectedLogin(github.status);
  const startShown = review.activeSessionId === null || review.activeStartTabId !== null;
  const queue = useReviewQueueStore.getState();
  if (login !== null && shouldRefreshQueueOnFocus(queue.entry, login, startShown, Date.now())) {
    void queue.refresh(login);
    void useRecentReviewsStore.getState().refresh();
  }
  if (origin === null || pr === null) {
    return;
  }
  const facts = usePullRequestFactsStore.getState();
  const reader = readerFor(github.status);
  if (shouldRefreshOnFocus(facts.facts[pullRequestKey(pr)] ?? null, reader, Date.now())) {
    void facts.refresh(pr, origin.reviewedHead);
  }
}

function reloadQueueAfterCheck(): void {
  void useQueueWatchStore
    .getState()
    .load()
    .then(() => {
      const lastCheck = useQueueWatchStore.getState().status?.lastCheck ?? null;
      const login = connectedLogin(useGitHubStore.getState().status);
      if (lastCheck === null || login === null) {
        return;
      }
      void useReviewQueueStore.getState().load(login, Date.parse(lastCheck));
      void useRecentReviewsStore.getState().refresh();
    });
}

function revealQueue(): void {
  const review = useReviewStore.getState();
  const stop = startStopFor(review.tabs, review.activeSessionId, review.activeStartTabId);
  switch (stop.kind) {
    case "here":
      break;
    case "startTab":
      review.activateStartTab(stop.id);
      break;
    case "newStartTab":
      review.openStartTab();
      break;
  }
  useQueueWatchStore.getState().askReveal();
}

export function useGitHubSync(): void {
  useEffect(() => {
    window.addEventListener("focus", refreshOnFocus);
    const commands = useAgentCommandStore.getState();
    void commands.load();
    void commands.loadRuns();
    void useQueueWatchStore.getState().load();
    const bridge = window.reviewer;
    const unsubscribes = bridge
      ? [
          bridge.onGitHubConnectionChanged(() => {
            const pr = selectActiveSlice(useReviewStore.getState())?.reviewOrigin?.pr ?? null;
            void rereadGitHubSignIn(pr);
          }),
          bridge.onAgentCommandRunsChanged(() => {
            void useAgentCommandStore.getState().loadRuns();
          }),
          bridge.onQueueWatchChanged(reloadQueueAfterCheck),
          bridge.onQueueWatchShow(revealQueue),
        ]
      : [];
    return () => {
      window.removeEventListener("focus", refreshOnFocus);
      for (const unsubscribe of unsubscribes) {
        unsubscribe();
      }
    };
  }, []);
}
