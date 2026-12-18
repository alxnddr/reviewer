import type { ReactElement } from "react";
import { CommentsToggle } from "@/components/CommentsToggle";
import { TabBar } from "@/components/TabBar";
import { DiffStyleToggle } from "@/components/DiffStyleToggle";
import { HistoryButtons } from "@/components/HistoryButtons";
import { OpenRepoInEditorButton } from "@/components/OpenRepoInEditorButton";
import { SettingsButton } from "@/components/SettingsButton";
import { SidebarToggle } from "@/components/SidebarToggle";
import { SubmitReviewButton } from "@/components/SubmitReviewButton";
import { useReviewStore } from "@/stores/review";

type TitleBarProps = {
  hasSidebar: boolean;
};

export function TitleBar({ hasSidebar }: TitleBarProps): ReactElement {
  const hasTabs = useReviewStore((state) => state.tabs.length > 0);

  // pl-24 clears the macOS traffic lights (hiddenInset in src/main/window.ts).
  return (
    <header className="app-region-drag flex h-[38px] shrink-0 items-center gap-3 border-b border-border bg-sidebar pr-3 pl-24">
      <HistoryButtons />
      <SidebarToggle disabled={!hasSidebar} />
      {hasTabs ? (
        <TabBar />
      ) : (
        <>
          <h1 className="text-sm">Reviewer</h1>
          <div className="min-w-6 flex-1" />
        </>
      )}
      <div className="flex items-center gap-0.5">
        <DiffStyleToggle />
        <OpenRepoInEditorButton disabled={!hasSidebar} />
        {hasSidebar && <SubmitReviewButton />}
        <CommentsToggle disabled={!hasSidebar} />
        <SettingsButton />
      </div>
    </header>
  );
}
