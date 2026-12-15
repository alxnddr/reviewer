import type { ReactElement } from "react";

export function FigureNote({ children }: { children: string }): ReactElement {
  return <p className="px-3 py-2 text-xs text-text-muted">{children}</p>;
}
