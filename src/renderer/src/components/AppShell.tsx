import { useEffect, useRef, type ReactElement, type ReactNode } from "react";
import { useDefaultLayout, type PanelImperativeHandle } from "react-resizable-panels";
import { TitleBar } from "@/components/TitleBar";
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable";
import { cn } from "@/lib/utils";
import { useUiPrefsStore } from "@/stores/ui-prefs";

type AppShellProps = {
  banner: ReactNode;
  notice: ReactNode;
  sidebar: ReactNode | null;
  children: ReactNode;
};

const RAIL_DEFAULT_SIZE = "256px";

function ContentWell({
  notice,
  className,
  children,
}: {
  notice: ReactNode;
  className: string;
  children: ReactNode;
}): ReactElement {
  return (
    <main id="app-content" className={cn("flex flex-col bg-background", className)}>
      {notice}
      <div className="min-h-0 flex-1">{children}</div>
    </main>
  );
}

export function AppShell({ banner, notice, sidebar, children }: AppShellProps): ReactElement {
  const { defaultLayout, onLayoutChanged } = useDefaultLayout({
    id: "reviewer.shell",
    storage: localStorage,
    onlySaveAfterUserInteractions: true,
  });
  const railCollapsed = useUiPrefsStore((state) => state.railCollapsed);
  const setRailCollapsed = useUiPrefsStore((state) => state.setRailCollapsed);
  const railRef = useRef<PanelImperativeHandle | null>(null);
  const hasSidebar = sidebar !== null;

  useEffect(() => {
    const rail = railRef.current;
    if (rail === null) {
      return;
    }
    if (railCollapsed) {
      rail.collapse();
    } else if (rail.isCollapsed()) {
      // resize() to the stored width, not expand(): expand forgets its size across a relaunch. A stored 0 is a rail dragged shut.
      const stored = defaultLayout?.["sidebar"];
      rail.resize(stored !== undefined && stored > 0 ? `${stored}%` : RAIL_DEFAULT_SIZE);
    }
  }, [railCollapsed, hasSidebar, defaultLayout]);

  if (!hasSidebar) {
    return (
      <div className="flex h-dvh flex-col">
        <TitleBar hasSidebar={false} />
        {banner}
        <ContentWell notice={notice} className="min-h-0 flex-1">
          {children}
        </ContentWell>
      </div>
    );
  }

  return (
    <div className="flex h-dvh flex-col">
      <TitleBar hasSidebar />
      {banner}
      <ResizablePanelGroup
        orientation="horizontal"
        defaultLayout={defaultLayout}
        onLayoutChanged={onLayoutChanged}
        className="min-h-0 flex-1"
      >
        <ResizablePanel
          id="sidebar"
          defaultSize={RAIL_DEFAULT_SIZE}
          minSize="208px"
          maxSize="560px"
          collapsible
          collapsedSize={0}
          panelRef={railRef}
          groupResizeBehavior="preserve-pixel-size"
          className="max-md:hidden"
          onResize={(size, _id, previous) => {
            // previous is undefined on the first measure, where an unlaid-out 0 would read as closed.
            if (previous !== undefined) {
              setRailCollapsed(size.asPercentage === 0);
            }
          }}
        >
          {sidebar}
        </ResizablePanel>
        <ResizableHandle className="max-md:hidden" />
        <ResizablePanel id="main" minSize="360px">
          <ContentWell notice={notice} className="h-full min-w-0">
            {children}
          </ContentWell>
        </ResizablePanel>
      </ResizablePanelGroup>
    </div>
  );
}
