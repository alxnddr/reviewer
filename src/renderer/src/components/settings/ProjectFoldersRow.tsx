import { useEffect, type ReactElement } from "react";
import { Folder, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { TooltipHint } from "@/components/ui/tooltip";
import type { ProjectFoldersEntry } from "@/lib/settings-catalog";
import { useLocalBranchesStore } from "@/stores/local-branches";

// Settings ▸ Branches' projects folders: main's list, Add Folder… (main's own dialog) and a
// remove per folder. Main is asked for the list each time the row is drawn.

export function ProjectFoldersRow({ entry }: { entry: ProjectFoldersEntry }): ReactElement {
  const folders = useLocalBranchesStore((state) => state.folders);
  const choose = useLocalBranchesStore((state) => state.chooseFolders);
  const remove = useLocalBranchesStore((state) => state.removeFolder);

  useEffect(() => {
    void useLocalBranchesStore.getState().load();
  }, []);

  return (
    <section aria-label={entry.label} className="flex flex-col gap-2 py-3.5">
      <div className="flex items-start justify-between gap-6">
        <div className="min-w-0 flex-1">
          <span className="text-base font-medium text-foreground">{entry.label}</span>
          <p className="mt-0.5 max-w-prose text-sm leading-snug text-text-muted">
            {entry.description}
          </p>
        </div>
        <Button size="sm" variant="outline" className="shrink-0" onClick={() => void choose()}>
          Add Folder…
        </Button>
      </div>
      {folders !== null && folders.length > 0 && (
        <ul className="flex flex-col rounded-lg bg-foreground/[0.04] py-1">
          {folders.map((folder) => (
            <li key={folder} className="group flex items-center gap-2 px-3 py-1 text-sm">
              <Folder aria-hidden="true" className="size-3.5 shrink-0 text-text-faint" />
              <TooltipHint content={folder} whenTruncated side="top" align="start">
                <span className="min-w-0 flex-1 truncate font-mono text-[0.95em] text-foreground">
                  {folder}
                </span>
              </TooltipHint>
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label={`Stop listing branches from ${folder}`}
                className="text-text-faint hover:text-foreground"
                onClick={() => void remove(folder)}
              >
                <X aria-hidden="true" />
              </Button>
            </li>
          ))}
        </ul>
      )}
      {folders !== null && folders.length === 0 && (
        <p className="text-sm text-text-faint">No folder yet.</p>
      )}
    </section>
  );
}
