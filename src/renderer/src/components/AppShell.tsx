import { useEffect, useRef, type ReactElement, type ReactNode, type RefObject } from "react";
import {
  useDefaultLayout,
  type Layout,
  type LayoutChangedMeta,
  type PanelImperativeHandle,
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

const RAIL_DEFAULT_PX = 256;
const INSPECTOR_DEFAULT_PX = 300;
const RAIL_DEFAULT_SIZE = `${RAIL_DEFAULT_PX}px`;
const INSPECTOR_DEFAULT_SIZE = `${INSPECTOR_DEFAULT_PX}px`;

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

const MAIN_MIN_PX = 360;

type SidePanel = {
  id: string;
  panel: RefObject<PanelImperativeHandle | null>;
  collapsed: boolean;
  setCollapsed: (collapsed: boolean) => void;
  fallbackPx: number;
};

// Only a drag or a resize key records a panel as shut; a window too narrow for it squeezes it to 0 without the reader asking.
function followLayout(layout: Layout, meta: LayoutChangedMeta, sides: readonly SidePanel[]): void {
  for (const side of sides) {
    const size = layout[side.id];
    if (size === undefined) {
      continue;
    }
    if (meta.isUserInteraction) {
      side.setCollapsed(size === 0);
    } else if (size === 0 && !side.collapsed) {
      const mainPx = ((layout["main"] ?? 0) / 100) * window.innerWidth;
      if (mainPx - MAIN_MIN_PX >= side.fallbackPx) {
        side.panel.current?.resize(`${side.fallbackPx}px`);
      }
    }
  }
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

type ShellLayout = {
  defaultLayout: Layout | undefined;
  railRef: RefObject<PanelImperativeHandle | null>;
  inspectorRef: RefObject<PanelImperativeHandle | null>;
  onLayoutChanged: (layout: Layout, meta: LayoutChangedMeta) => void;
};

function useShellLayout(hasSidebar: boolean): ShellLayout {
  const { defaultLayout, onLayoutChanged: saveLayout } = useDefaultLayout({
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

  const onLayoutChanged = (layout: Layout, meta: LayoutChangedMeta): void => {
    saveLayout(layout, meta);
    followLayout(layout, meta, [
      {
        id: "sidebar",
        panel: railRef,
        collapsed: railCollapsed,
        setCollapsed: setRailCollapsed,
        fallbackPx: RAIL_DEFAULT_PX,
      },
      {
        id: "inspector",
        panel: inspectorRef,
        collapsed: commentsCollapsed,
        setCollapsed: setCommentsCollapsed,
        fallbackPx: INSPECTOR_DEFAULT_PX,
      },
    ]);
  };
  return { defaultLayout, railRef, inspectorRef, onLayoutChanged };
}

export function AppShell({
  banner,
  notice,
  sidebar,
  inspector,
  children,
}: AppShellProps): ReactElement {
  const hasSidebar = sidebar !== null;
  const { defaultLayout, railRef, inspectorRef, onLayoutChanged } = useShellLayout(hasSidebar);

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
        >
          {inspector}
        </ResizablePanel>
      </ResizablePanelGroup>
    </div>
  );
}
