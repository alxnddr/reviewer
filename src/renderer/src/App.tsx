import { useEffect, type ReactElement } from "react";
import { AppShell } from "@/components/AppShell";
import { CliBanner } from "@/components/CliBanner";
import { CommentsPanel } from "@/components/CommentsPanel";
import { DiffScreen } from "@/components/DiffScreen";
import { DiffWorkerPool } from "@/components/DiffWorkerPool";
import {
  EditorOpenFailureBanner,
  OpenFailureBanner,
  ReviewOpenFailureBanner,
} from "@/components/FailureBanner";
import { HeadMovedDialog } from "@/components/GitHubPosting";
import { GuideScreen } from "@/components/GuideScreen";
import { PostSheet } from "@/components/PostSheet";
import { PullRequestDialog } from "@/components/PullRequestDialog";
import { RecentReviews } from "@/components/RecentReviews";
import { ReviewDropZone } from "@/components/ReviewDropZone";
import { SettingsDialog } from "@/components/SettingsDialog";
import { ShortcutsDialog } from "@/components/ShortcutsDialog";
import { Sidebar } from "@/components/Sidebar";
import { SidebarNav } from "@/components/SidebarNav";
import { StartScreen } from "@/components/StartScreen";
import { SummaryScreen } from "@/components/SummaryScreen";
import { useGitHubSync } from "@/lib/use-github-sync";
import { useMenuCommands } from "@/lib/use-menu-commands";
import {
  useHistoryCommands,
  usePageShortcuts,
  useRegionShortcut,
  useReviewShortcuts,
} from "@/lib/use-review-keys";
import { useQueueWatchStore } from "@/stores/queue-watch";
import { selectActiveSlice, useReviewStore } from "@/stores/review";
import type { Surface } from "@/stores/review/slice";

function ReviewSurface({ sessionId }: { sessionId: string | null }): ReactElement {
  const surface: Surface = useReviewStore((state) => {
    const slice = selectActiveSlice(state);
    return slice === null || slice.overview === null ? "diff" : slice.surface;
  });
  switch (surface) {
    // Keyed per session: each page's scroll position is per session.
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
  const showStart = activeSessionId === null || activeStartTabId !== null;
  const endVisit = useQueueWatchStore((state) => state.endVisit);
  // Ended on the switch, not on unmount: StrictMode and start-tab swaps unmount too.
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
  useMenuCommands();
  useGitHubSync();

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
          inspector={showStart ? null : <CommentsPanel key={activeSessionId} />}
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
