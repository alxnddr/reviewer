import { useEffect, type ReactElement } from "react";
import { AppShell } from "@/components/AppShell";
import { CliBanner } from "@/components/CliBanner";
import { DiffScreen } from "@/components/DiffScreen";
import { DiffWorkerPool } from "@/components/DiffWorkerPool";
import {
  EditorOpenFailureBanner,
  OpenFailureBanner,
  ReviewOpenFailureBanner,
} from "@/components/FailureBanner";
import { ReviewDropZone } from "@/components/ReviewDropZone";
import { GuideScreen } from "@/components/GuideScreen";
import { SummaryScreen } from "@/components/SummaryScreen";
import { HeadMovedDialog } from "@/components/GitHubPosting";
import { PostSheet } from "@/components/PostSheet";
import { openActiveOnGitHub } from "@/components/OpenOnGitHub";
import { PullRequestDialog } from "@/components/PullRequestDialog";
import { RecentReviews } from "@/components/RecentReviews";
import { SettingsDialog } from "@/components/SettingsDialog";
import { ShortcutsDialog } from "@/components/ShortcutsDialog";
import { Sidebar } from "@/components/Sidebar";
import { SidebarNav } from "@/components/SidebarNav";
import { StartScreen } from "@/components/StartScreen";
import { editorRequestFor } from "@/lib/editor-target";
import { nextRegion, visibleRegions } from "@/lib/focus-regions";
import { shouldRefreshOnFocus, shouldRefreshQueueOnFocus } from "@/lib/focus-refresh";
import { readerFor } from "@/lib/github-connection";
import { refreshPullRequest } from "@/lib/pull-request-refresh";
import { connectedLogin } from "../../shared/github-posting";
import { startStopFor } from "@/lib/queue-watch-visit";
import { rereadGitHubSignIn } from "@/lib/github-recheck";
import {
  answersEnter,
  isEditable,
  keyTarget,
  modalOpen,
  shortcutBlocked,
} from "@/lib/shortcut-guard";
import { useAgentCommandStore } from "@/stores/agent-command";
import { useEditorStore } from "@/stores/editor";
import { useGitHubStore } from "@/stores/github";
import { factsKey, usePullRequestFactsStore } from "@/stores/pull-request-facts";
import { usePullRequestStore } from "@/stores/pull-request";
import { useQueueWatchStore } from "@/stores/queue-watch";
import { useRecentReviewsStore } from "@/stores/recent-reviews";
import { useReviewQueueStore } from "@/stores/review-queue";
import { useSettingsStore } from "@/stores/settings";
import { selectActiveSlice, useReviewStore } from "@/stores/review";
import { listsFindings, type Surface } from "@/stores/review/slice";
import type { DocPage } from "@/lib/scroll";
import { useUiPrefsStore } from "@/stores/ui-prefs";

function pageForKey(key: string): DocPage | null {
  switch (key) {
    case "o":
      return "summary";
    case "O":
      return "guide";
    default:
      return null;
  }
}

function usePageShortcuts(): void {
  const hasOverview = useReviewStore((state) => selectActiveSlice(state)?.overview != null);
  const openPage = useReviewStore((state) => state.openPage);
  const closePage = useReviewStore((state) => state.closePage);

  useEffect(() => {
    if (!hasOverview) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      const page = pageForKey(event.key);
      if (page === null || shortcutBlocked(event)) {
        return;
      }
      event.preventDefault();
      const surface = selectActiveSlice(useReviewStore.getState())?.surface ?? "diff";
      if (surface === page) {
        closePage();
      } else {
        openPage(page);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [hasOverview, openPage, closePage]);
}

function useReviewShortcuts(): void {
  const selectAdjacentFile = useReviewStore((state) => state.selectAdjacentFile);
  const stepComment = useReviewStore((state) => state.stepComment);
  const stepFinding = useReviewStore((state) => state.stepFinding);
  const toggleFinding = useReviewStore((state) => state.toggleFinding);
  const clearActiveComment = useReviewStore((state) => state.clearActiveComment);
  const toggleFileRead = useReviewStore((state) => state.toggleFileRead);
  const markFileReadAndAdvance = useReviewStore((state) => state.markFileReadAndAdvance);
  const openInEditor = useEditorStore((state) => state.open);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (shortcutBlocked(event)) {
        return;
      }
      switch (event.key) {
        case "e": {
          event.preventDefault();
          const slice = selectActiveSlice(useReviewStore.getState());
          if (slice === null) {
            break;
          }
          const target = editorRequestFor({
            files: slice.diff.phase === "loaded" ? slice.diff.files : null,
            selectedFilePath: slice.selectedFilePath,
            activeCommentId: slice.activeCommentId,
            comments: slice.comments,
          });
          if (target !== null) {
            void openInEditor({ kind: "file", sessionId: slice.id, ...target });
          }
          break;
        }
        case "g":
        case "G":
          event.preventDefault();
          openActiveOnGitHub(event.key === "g" ? "pullRequest" : "focused");
          break;
        case "j":
        case "k":
          event.preventDefault();
          selectAdjacentFile(event.key === "j" ? 1 : -1);
          break;
        case "n":
        case "p": {
          event.preventDefault();
          const direction = event.key === "n" ? 1 : -1;
          const surface = selectActiveSlice(useReviewStore.getState())?.surface ?? "diff";
          if (listsFindings(surface)) {
            stepFinding(direction);
          } else {
            stepComment(direction);
          }
          break;
        }
        case "Enter": {
          const slice = selectActiveSlice(useReviewStore.getState());
          if (
            slice === null ||
            !listsFindings(slice.surface) ||
            slice.activeCommentId === null ||
            answersEnter(keyTarget(event))
          ) {
            break;
          }
          event.preventDefault();
          toggleFinding(slice.activeCommentId);
          break;
        }
        case "r":
          event.preventDefault();
          toggleFileRead();
          break;
        case "R":
          event.preventDefault();
          markFileReadAndAdvance();
          break;
        case "Escape":
          clearActiveComment();
          break;
        default:
          break;
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    selectAdjacentFile,
    stepComment,
    stepFinding,
    toggleFinding,
    clearActiveComment,
    toggleFileRead,
    markFileReadAndAdvance,
    openInEditor,
  ]);
}

function useRegionShortcut(): void {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== "F6" || event.metaKey || event.ctrlKey || event.altKey) {
        return;
      }
      const target = nextRegion(visibleRegions(), document.activeElement, event.shiftKey ? -1 : 1);
      if (target === null) {
        return;
      }
      event.preventDefault();
      target.focus();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);
}

function useHistoryCommands(): void {
  const goBack = useReviewStore((state) => state.goBack);
  const goForward = useReviewStore((state) => state.goForward);

  useEffect(() => {
    const blocked = (): boolean => isEditable(document.activeElement) || modalOpen();
    const go = (direction: "back" | "forward"): void => {
      if (blocked()) {
        return;
      }
      if (direction === "back") {
        goBack();
      } else {
        goForward();
      }
    };
    const onMouseUp = (event: MouseEvent): void => {
      if (event.button !== 3 && event.button !== 4) {
        return;
      }
      event.preventDefault();
      go(event.button === 3 ? "back" : "forward");
    };
    window.addEventListener("mouseup", onMouseUp);
    const unsubscribe = window.reviewer?.onHistoryCommand(go);
    return () => {
      window.removeEventListener("mouseup", onMouseUp);
      unsubscribe?.();
    };
  }, [goBack, goForward]);
}

function useRecentReviewsCommand(): void {
  const open = useRecentReviewsStore((state) => state.open);
  const openPanel = useRecentReviewsStore((state) => state.openPanel);
  const close = useRecentReviewsStore((state) => state.close);

  useEffect(() => {
    const bridge = window.reviewer;
    if (!bridge) {
      return;
    }
    return bridge.onOpenRecentReviewsCommand(() => {
      if (open) {
        close();
      } else {
        openPanel();
      }
    });
  }, [open, openPanel, close]);
}

function useReviewPullRequestCommand(): void {
  const toggle = usePullRequestStore((state) => state.toggle);
  useEffect(() => window.reviewer?.onReviewPullRequestCommand(toggle), [toggle]);
}

function useSettingsCommand(): void {
  const toggleDialog = useSettingsStore((state) => state.toggleDialog);
  useEffect(() => window.reviewer?.onOpenSettingsCommand(toggleDialog), [toggleDialog]);
}

function useSidebarCommand(): void {
  const toggleRail = useUiPrefsStore((state) => state.toggleRail);
  useEffect(() => window.reviewer?.onToggleSidebarCommand(toggleRail), [toggleRail]);
}

function useOpenRepoInEditorCommand(): void {
  const open = useEditorStore((state) => state.open);
  useEffect(
    () =>
      window.reviewer?.onOpenRepoInEditorCommand(() => {
        const sessionId = useReviewStore.getState().activeSessionId;
        if (sessionId !== null) {
          void open({ kind: "repo", sessionId });
        }
      }),
    [open],
  );
}

function useOpenPullRequestOnGitHubCommand(): void {
  useEffect(
    () =>
      window.reviewer?.onOpenPullRequestOnGitHubCommand(() => openActiveOnGitHub("pullRequest")),
    [],
  );
}

function useRefreshPullRequestCommand(): void {
  useEffect(
    () =>
      window.reviewer?.onRefreshPullRequestCommand(() => {
        const sessionId = useReviewStore.getState().activeSessionId;
        if (sessionId !== null) {
          void refreshPullRequest(sessionId);
        }
      }),
    [],
  );
}

function useFocusRefresh(): void {
  useEffect(() => {
    const onFocus = (): void => {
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
      const store = usePullRequestFactsStore.getState();
      const reader = readerFor(github.status);
      if (shouldRefreshOnFocus(store.facts[factsKey(pr)] ?? null, reader, Date.now())) {
        void store.refresh(pr, origin.reviewedHead);
      }
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, []);
}

function useGitHubConnectionChanged(): void {
  useEffect(
    () =>
      window.reviewer?.onGitHubConnectionChanged(() => {
        const pr = selectActiveSlice(useReviewStore.getState())?.reviewOrigin?.pr ?? null;
        void rereadGitHubSignIn(pr);
      }),
    [],
  );
}

function useAgentCommand(): void {
  useEffect(() => {
    const store = useAgentCommandStore.getState();
    void store.load();
    void store.loadRuns();
    return window.reviewer?.onAgentCommandRunsChanged(() => {
      void useAgentCommandStore.getState().loadRuns();
    });
  }, []);
}

function useQueueWatch(): void {
  useEffect(() => {
    void useQueueWatchStore.getState().load();
    const bridge = window.reviewer;
    if (!bridge) {
      return;
    }
    const unsubscribes = [
      bridge.onQueueWatchChanged(() => {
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
      }),
      bridge.onQueueWatchShow(() => {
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
      }),
    ];
    return () => {
      for (const unsubscribe of unsubscribes) {
        unsubscribe();
      }
    };
  }, []);
}

function ReviewSurface({ sessionId }: { sessionId: string | null }): ReactElement {
  const surface: Surface = useReviewStore((state) => {
    const slice = selectActiveSlice(state);
    return slice === null || slice.overview === null ? "diff" : slice.surface;
  });
  switch (surface) {
    case "summary":
      return <SummaryScreen key={sessionId} />;
    case "guide":
      return <GuideScreen key={sessionId} />;
    case "diff":
      return <DiffScreen />;
  }
}

export function App(): ReactElement {
  const activeSessionId = useReviewStore((state) => state.activeSessionId);
  const activeStartTabId = useReviewStore((state) => state.activeStartTabId);
  const openFailure = useReviewStore((state) => state.openFailure);
  const hydrate = useReviewStore((state) => state.hydrate);
  const openRepository = useReviewStore((state) => state.openRepository);
  const openReview = useReviewStore((state) => state.openReview);
  const copyActiveCommentPrompt = useReviewStore((state) => state.copyActiveCommentPrompt);
  const copyAllCommentsPrompt = useReviewStore((state) => state.copyAllCommentsPrompt);
  const syncSessions = useReviewStore((state) => state.syncSessions);
  const closeSession = useReviewStore((state) => state.closeSession);
  const cycleActiveSession = useReviewStore((state) => state.cycleActiveSession);
  const activateTabByOrdinal = useReviewStore((state) => state.activateTabByOrdinal);
  const openStartTab = useReviewStore((state) => state.openStartTab);
  const showStart = activeSessionId === null || activeStartTabId !== null;
  const endVisit = useQueueWatchStore((state) => state.endVisit);
  useEffect(() => {
    if (!showStart) {
      endVisit();
    }
  }, [showStart, endVisit]);

  useEffect(() => {
    void hydrate();
  }, [hydrate]);

  usePageShortcuts();
  useHistoryCommands();
  useReviewShortcuts();
  useRegionShortcut();
  useRecentReviewsCommand();
  useSettingsCommand();
  useReviewPullRequestCommand();
  useSidebarCommand();
  useFocusRefresh();
  useGitHubConnectionChanged();
  useAgentCommand();
  useQueueWatch();
  useOpenRepoInEditorCommand();
  useOpenPullRequestOnGitHubCommand();
  useRefreshPullRequestCommand();

  useEffect(() => {
    const bridge = window.reviewer;
    if (!bridge) {
      return;
    }
    const unsubscribes = [
      bridge.onOpenRepoCommand(() => void openRepository()),
      bridge.onOpenReviewCommand(() => void openReview()),
      bridge.onCopyCommentPromptCommand(() => void copyActiveCommentPrompt()),
      bridge.onCopyAllCommentsPromptCommand(() => void copyAllCommentsPrompt()),
      bridge.onSessionsChanged(() => void syncSessions()),
      bridge.onReviewShow(() => {
        void syncSessions().then(() => {
          const shown = useReviewStore.getState();
          if (shown.activeSessionId !== null) {
            shown.activateSession(shown.activeSessionId);
          }
        });
      }),
      bridge.onNewTabCommand(openStartTab),
      bridge.onCloseTabCommand(() => closeSession()),
      bridge.onCycleTabCommand(cycleActiveSession),
      bridge.onActivateTabCommand(activateTabByOrdinal),
    ];
    return () => {
      for (const unsubscribe of unsubscribes) {
        unsubscribe();
      }
    };
  }, [
    openRepository,
    openReview,
    copyActiveCommentPrompt,
    copyAllCommentsPrompt,
    syncSessions,
    closeSession,
    cycleActiveSession,
    activateTabByOrdinal,
    openStartTab,
  ]);

  return (
    <DiffWorkerPool>
      <ShortcutsDialog />
      <SettingsDialog />
      <RecentReviews />
      <PullRequestDialog />
      <PostSheet />
      <HeadMovedDialog />
      <ReviewDropZone>
        <AppShell
          notice={<CliBanner />}
          banner={
            <>
              <OpenFailureBanner />
              <ReviewOpenFailureBanner />
              <EditorOpenFailureBanner />
            </>
          }
          sidebar={
            showStart ? null : (
              <Sidebar>
                <SidebarNav key={activeSessionId} />
              </Sidebar>
            )
          }
        >
          {showStart ? (
            <StartScreen key={activeStartTabId ?? "start"} failure={openFailure} />
          ) : (
            <ReviewSurface sessionId={activeSessionId} />
          )}
        </AppShell>
      </ReviewDropZone>
    </DiffWorkerPool>
  );
}
