import { useEffect, useState, type ReactElement } from "react";
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Kbd } from "@/components/ui/kbd";
import { isEditable } from "@/lib/shortcut-guard";
import { SHORTCUT_SHEET } from "@/lib/shortcuts";

function useShortcutsShortcut(toggle: () => void): void {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.metaKey || event.ctrlKey || event.altKey || isEditable(event.target)) {
        return;
      }
      if (event.key === "?") {
        event.preventDefault();
        toggle();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [toggle]);
}

export function ShortcutsDialog(): ReactElement {
  const [open, setOpen] = useState(false);
  useShortcutsShortcut(() => setOpen((value) => !value));

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent
        variant="glass"
        showCloseButton={false}
        className="top-[12vh] w-[min(40rem,calc(100%-4rem))]"
      >
        <header className="flex flex-col gap-1 border-b border-foreground/10 px-5 py-4">
          <DialogPrimitive.Title className="text-base leading-none font-medium text-foreground">
            Keyboard shortcuts
          </DialogPrimitive.Title>
          <DialogPrimitive.Description className="text-sm text-text-muted">
            Single keys work anywhere except inside a text field.
          </DialogPrimitive.Description>
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 py-4 sm:columns-2 sm:gap-8">
          {SHORTCUT_SHEET.map((group) => (
            <section key={group.id} className="mb-5 break-inside-avoid last:mb-0">
              <h3 className="text-xs text-text-muted">{group.title}</h3>
              {group.note !== undefined && (
                <p className="mt-0.5 text-xs text-text-faint">{group.note}</p>
              )}
              <dl className="mt-2 flex flex-col gap-1.5">
                {group.shortcuts.map((shortcut) => (
                  <div key={shortcut.id} className="flex items-baseline gap-3">
                    <dt className="flex w-24 shrink-0 items-center gap-1">
                      {shortcut.keys.map((key, index) => (
                        <span key={key} className="flex items-center gap-1">
                          {index > 0 && shortcut.range === true && (
                            <span className="text-text-faint">…</span>
                          )}
                          <Kbd className="h-5.5 min-w-5.5 px-1.5 text-xs">{key}</Kbd>
                        </span>
                      ))}
                    </dt>
                    <dd className="min-w-0 text-sm leading-snug text-foreground">
                      {shortcut.label}
                    </dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
        </div>

        <footer className="flex items-center justify-end border-t border-foreground/10 px-5 py-2 text-xs text-text-faint">
          <span className="flex items-center gap-1">
            <Kbd>Esc</Kbd>
            close
          </span>
        </footer>
      </DialogContent>
    </Dialog>
  );
}
