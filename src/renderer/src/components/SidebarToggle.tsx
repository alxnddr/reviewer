import type { ReactElement } from "react";
import { PanelLeft } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ShortcutHint } from "@/components/ui/kbd";
import { TooltipHint } from "@/components/ui/tooltip";
import { useUiPrefsStore } from "@/stores/ui-prefs";

export function SidebarToggle({ disabled }: { disabled: boolean }): ReactElement {
  const railCollapsed = useUiPrefsStore((state) => state.railCollapsed);
  const toggleRail = useUiPrefsStore((state) => state.toggleRail);

  return (
    <TooltipHint
      side="bottom"
      align="start"
      content={
        <ShortcutHint id="sidebar.toggle" label={railCollapsed ? "Show sidebar" : "Hide sidebar"} />
      }
    >
      <Button
        variant="chrome"
        size="icon"
        className="app-region-no-drag"
        aria-label="Sidebar"
        disabled={disabled}
        aria-pressed={!disabled && !railCollapsed}
        onClick={toggleRail}
      >
        <PanelLeft />
      </Button>
    </TooltipHint>
  );
}
