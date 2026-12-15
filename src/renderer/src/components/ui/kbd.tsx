import type { ReactElement } from "react";

import { cn } from "@/lib/utils";
import { shortcut, shortcutLabel, type ShortcutId } from "@/lib/shortcuts";

export function Kbd({ children, className }: { children: string; className?: string }) {
  return (
    <kbd
      data-slot="kbd"
      className={cn(
        "pointer-events-none inline-flex h-4.5 min-w-4.5 shrink-0 items-center justify-center rounded-sm bg-current/15 px-1 font-sans text-2xs leading-none font-medium select-none",
        className,
      )}
    >
      {children}
    </kbd>
  );
}

export function ShortcutHint({ id, label }: { id: ShortcutId; label?: string }): ReactElement {
  return (
    <>
      {label ?? shortcutLabel(id)}
      {shortcut(id).keys.map((key) => (
        <Kbd key={key}>{key}</Kbd>
      ))}
    </>
  );
}
