import { useEffect } from "react";
import { openActiveOnGitHub } from "@/components/OpenOnGitHub";
import { refreshPullRequest } from "@/stores/pull-request-refresh";
import { useEditorStore } from "@/stores/editor";
import { usePullRequestStore } from "@/stores/pull-request";
import { useRecentReviewsStore } from "@/stores/recent-reviews";
import { openPostSheet } from "@/lib/use-posting-view";
import { isEditable, modalOpen } from "@/lib/shortcut-guard";
import { selectActivePr, useReviewStore } from "@/stores/review";
import { useSettingsStore } from "@/stores/settings";
import { useUiPrefsStore } from "@/stores/ui-prefs";

const review = useReviewStore.getState;

function showReview(): void {
  void review()
    .syncSessions()
    .then(() => {
      const shown = review();
      if (shown.activeSessionId !== null) {
        shown.activateSession(shown.activeSessionId);
      }
    });
}

function toggleRecentReviews(): void {
  const recent = useRecentReviewsStore.getState();
  if (recent.open) {
    recent.close();
  } else {
    recent.openPanel();
  }
}

function openRepoInEditor(): void {
  const sessionId = review().activeSessionId;
  if (sessionId !== null) {
    void useEditorStore.getState().open({ kind: "repo", sessionId });
  }
}

function refreshActivePullRequest(): void {
  const sessionId = review().activeSessionId;
  if (sessionId !== null) {
    void refreshPullRequest(sessionId);
  }
}

function submitActiveReview(): void {
  // An open editor would post its last saved text, and another dialog would stack a second modal.
  if (modalOpen() || isEditable(document.activeElement)) {
    return;
  }
  const state = review();
  if (
    state.activeStartTabId === null &&
    state.activeSessionId !== null &&
    selectActivePr(state) !== null
  ) {
    openPostSheet(state.activeSessionId);
  }
}

export function useMenuCommands(): void {
  useEffect(() => {
    const bridge = window.reviewer;
    if (!bridge) {
      return;
    }
    const unsubscribes = [
      bridge.onOpenRepoCommand(() => void review().openRepository()),
      bridge.onOpenReviewCommand(() => void review().openReview()),
      bridge.onCopyCommentPromptCommand(() => void review().copyActiveCommentPrompt()),
      bridge.onCopyAllCommentsPromptCommand(() => void review().copyAllCommentsPrompt()),
      bridge.onSessionsChanged(() => void review().syncSessions()),
      bridge.onReviewShow(showReview),
      bridge.onNewTabCommand(() => review().openStartTab()),
      bridge.onCloseTabCommand(() => review().closeSession()),
      bridge.onCycleTabCommand((direction) => review().cycleActiveSession(direction)),
      bridge.onActivateTabCommand((ordinal) => review().activateTabByOrdinal(ordinal)),
      bridge.onOpenRecentReviewsCommand(toggleRecentReviews),
      bridge.onReviewPullRequestCommand(() => usePullRequestStore.getState().toggle()),
      bridge.onOpenSettingsCommand(() => useSettingsStore.getState().toggleDialog()),
      bridge.onToggleSidebarCommand(() => useUiPrefsStore.getState().toggleRail()),
      bridge.onToggleCommentsCommand(() => useUiPrefsStore.getState().toggleComments()),
      bridge.onSubmitReviewCommand(submitActiveReview),
      bridge.onOpenRepoInEditorCommand(openRepoInEditor),
      bridge.onOpenPullRequestOnGitHubCommand(() => openActiveOnGitHub("pullRequest")),
      bridge.onRefreshPullRequestCommand(refreshActivePullRequest),
    ];
    return () => {
      for (const unsubscribe of unsubscribes) {
        unsubscribe();
      }
    };
  }, []);
}
