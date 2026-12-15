import type { ReactElement, ReactNode } from "react";

type SidebarProps = {
  children?: ReactNode;
};

export function Sidebar({ children }: SidebarProps): ReactElement {
  return (
    <aside className="flex h-full min-w-0 flex-col border-r border-border bg-sidebar">
      {children ?? <div className="flex-1" />}
    </aside>
  );
}
