import { useEffect, useRef, type ReactElement, type ReactNode, type RefObject } from "react";
import {
  useDefaultLayout,
  type PanelImperativeHandle,
  type OnPanelResize,
} from "react-resizable-panels";
import { TitleBar } from "@/components/TitleBar";
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable";
import { cn } from "@/lib/utils";
import { useUiPrefsStore } from "@/stores/ui-prefs";

type AppShellProps = {
  banner: ReactNode;
  notice: ReactNode;
  sidebar: ReactNode | null;
  inspector: ReactNode;
  children: ReactNode;
};

const RAIL_DEFAULT_SIZE = "256px";
const INSPECTOR_DEFAULT_SIZE = "300px";

type PanelCollapse = {
  panel: RefObject<PanelImperativeHandle | null>;
  collapsed: boolean;
  stored: number | undefined;
  fallback: string;
  mounted: boolean;
};

function usePanelCollapse({ panel, collapsed, stored, fallback, mounted }: PanelCollapse): void {
  useEffect(() => {
    const handle = panel.current;
    if (handle === null) {
      return;
    }
    if (collapsed) {
      handle.collapse();
    } else if (handle.isCollapsed()) {
      // resize() to the stored width, not expand(): expand forgets its size across a relaunch. A stored 0 is a panel dragged shut.
      handle.resize(stored !== undefined && stored > 0 ? `${stored}%` : fallback);
    }
  }, [panel, collapsed, stored, fallback, mounted]);
}

function collapseOnDrag(setCollapsed: (collapsed: boolean) => void): NonNullable<OnPanelResize> {
  return (size, _id, previous) => {
    // previous is undefined on the first measure, where an unlaid-out 0 would read as closed.
    if (previous !== undefined) {
      setCollapsed(size.asPercentage === 0);
    }
  };
}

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

export function AppShell({
  banner,
  notice,
  sidebar,
  inspector,
  children,
}: AppShellProps): ReactElement {
  const { defaultLayout, onLayoutChanged } = useDefaultLayout({
    id: "reviewer.shell",
    storage: localStorage,
    onlySaveAfterUserInteractions: true,
  });
  const railCollapsed = useUiPrefsStore((state) => state.railCollapsed);
  const setRailCollapsed = useUiPrefsStore((state) => state.setRailCollapsed);
  const commentsCollapsed = useUiPrefsStore((state) => state.commentsCollapsed);
  const setCommentsCollapsed = useUiPrefsStore((state) => state.setCommentsCollapsed);
  const railRef = useRef<PanelImperativeHandle | null>(null);
  const inspectorRef = useRef<PanelImperativeHandle | null>(null);
  const hasSidebar = sidebar !== null;

  usePanelCollapse({
    panel: railRef,
    collapsed: railCollapsed,
    stored: defaultLayout?.["sidebar"],
    fallback: RAIL_DEFAULT_SIZE,
    mounted: hasSidebar,
  });
  usePanelCollapse({
    panel: inspectorRef,
    collapsed: commentsCollapsed,
    stored: defaultLayout?.["inspector"],
    fallback: INSPECTOR_DEFAULT_SIZE,
    mounted: hasSidebar,
  });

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
          onResize={collapseOnDrag(setRailCollapsed)}
        >
          {sidebar}
        </ResizablePanel>
        <ResizableHandle className="max-md:hidden" />
        <ResizablePanel id="main" minSize="360px">
          <ContentWell notice={notice} className="h-full min-w-0">
            {children}
          </ContentWell>
        </ResizablePanel>
        <ResizableHandle />
        <ResizablePanel
          id="inspector"
          defaultSize={INSPECTOR_DEFAULT_SIZE}
          minSize="228px"
          maxSize="480px"
          collapsible
          collapsedSize={0}
          panelRef={inspectorRef}
          groupResizeBehavior="preserve-pixel-size"
          onResize={collapseOnDrag(setCommentsCollapsed)}
        >
          {inspector}
        </ResizablePanel>
      </ResizablePanelGroup>
    </div>
  );
}
