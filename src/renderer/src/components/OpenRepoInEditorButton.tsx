import type { ReactElement } from "react";
import { FolderOpen } from "lucide-react";
import { editorMeta } from "../../../shared/editors";
import { Button } from "@/components/ui/button";
import { TooltipHint } from "@/components/ui/tooltip";
import { repoEditorAvailability } from "@/lib/editor-target";
import { useEditorStore } from "@/stores/editor";
import { selectActiveSlice, useReviewStore } from "@/stores/review";
import { useSettingsStore } from "@/stores/settings";

export function OpenRepoInEditorButton({ disabled }: { disabled: boolean }): ReactElement {
  const editor = useSettingsStore((state) => state.resolved.editor);
  const sessionId = useReviewStore((state) => state.activeSessionId);
  const repoName = useReviewStore((state) => selectActiveSlice(state)?.repo.name ?? null);
  const frozen = useReviewStore(
    (state) => selectActiveSlice(state)?.reviewDiff?.kind === "frozenPatch",
  );
  const open = useEditorStore((state) => state.open);

  if (disabled || sessionId === null) {
    return (
      <Button
        variant="chrome"
        size="icon"
        className="app-region-no-drag"
        aria-label="Open the repository in an editor"
        disabled
      >
        <FolderOpen />
      </Button>
    );
  }

  const availability = repoEditorAvailability({ editor, frozen });
  const ready = availability === "ready";
  const hint = hintFor(availability, repoName, editor === "none" ? null : editorMeta(editor).label);

  return (
    <TooltipHint side="bottom" align="end" content={hint}>
      <Button
        variant="chrome"
        size="icon"
        className="app-region-no-drag"
        aria-label={hint}
        aria-disabled={!ready}
        onClick={() => {
          if (ready) {
            void open({ kind: "repo", sessionId });
          }
        }}
      >
        <FolderOpen />
      </Button>
    </TooltipHint>
  );
}

function hintFor(
  availability: ReturnType<typeof repoEditorAvailability>,
  repoName: string | null,
  editorLabel: string | null,
): string {
  switch (availability) {
    case "ready":
      return `Open ${repoName ?? "the repository"} in ${editorLabel ?? "editor"}`;
    case "frozen":
      return "Locate the repository first to open it in an editor";
    case "noEditor":
      return "Choose an editor in Settings to open the repository";
  }
}
