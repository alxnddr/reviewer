import { type ReactElement, type ReactNode } from "react";

export function InlineCode({ children }: { children: ReactNode }): ReactElement {
  return (
    <code className="rounded-[4px] bg-foreground/8 px-1 py-0.5 font-mono text-[0.9em]">
      {children}
    </code>
  );
}
