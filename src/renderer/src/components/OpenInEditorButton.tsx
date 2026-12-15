import { memo, type ReactElement } from "react";
import { ExternalLink } from "lucide-react";
import { editorMeta } from "../../../shared/editors";
import { Button } from "@/components/ui/button";
import { TooltipHint } from "@/components/ui/tooltip";
import { editorAvailability, editorTargetFor, fileForPath } from "@/lib/editor-target";
import { cn } from "@/lib/utils";
import { useEditorStore } from "@/stores/editor";
import { selectActiveSlice, useReviewStore } from "@/stores/review";
import { useSettingsStore } from "@/stores/settings";

type OpenInEditorButtonProps = {
  path: string;
  hintSide: "top" | "bottom";
  hintAlign: "start" | "center" | "end";
};

export const OpenInEditorButton = memo(function OpenInEditorButton({
  path,
  hintSide,
  hintAlign,
}: OpenInEditorButtonProps): ReactElement {
  const editor = useSettingsStore((state) => state.resolved.editor);
  const sessionId = useReviewStore((state) => state.activeSessionId);
  const frozen = useReviewStore(
    (state) => selectActiveSlice(state)?.reviewDiff?.kind === "frozenPatch",
  );
  const file = useReviewStore((state) => {
    const diff = selectActiveSlice(state)?.diff;
    return diff?.phase === "loaded" ? fileForPath(diff.files, path) : null;
  });
  const open = useEditorStore((state) => state.open);

  const availability = editorAvailability({ editor, frozen, file });
  const ready = availability === "ready";
  const hint = hintFor(availability, editor === "none" ? null : editorMeta(editor).label);

  return (
    <TooltipHint content={hint} side={hintSide} align={hintAlign}>
      <Button
        variant="ghost"
        size="icon-xs"
        aria-label={hint}
        aria-disabled={!ready}
        className={cn(
          "text-text-muted",
          !ready && "cursor-default opacity-40 hover:bg-transparent hover:text-text-muted",
        )}
        onClick={() => {
          if (!ready || sessionId === null) {
            return;
          }
          const target = file === null ? { path } : editorTargetFor(file, null);
          void open({ kind: "file", sessionId, ...target });
        }}
      >
        <ExternalLink />
      </Button>
    </TooltipHint>
  );
});

function hintFor(
  availability: ReturnType<typeof editorAvailability>,
  label: string | null,
): string {
  switch (availability) {
    case "ready":
      return `Open in ${label ?? "editor"}`;
    case "frozen":
      return "Locate the repository first to open files in an editor";
    case "noEditor":
      return "Choose an editor in Settings to open files";
    case "deleted":
      return "Deleted by this change; nothing on disk to open";
  }
}
