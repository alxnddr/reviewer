import { memo, useCallback, useMemo, type ReactElement } from "react";
import type { CodeViewProps } from "@pierre/diffs/react";
import { Check, ChevronDown, ChevronRight, Copy } from "lucide-react";
import type { DiffSlot } from "../../../../shared/diff/comment-annotations";
import type { PatchFile } from "../../../../shared/diff/patch";
import { Button } from "@/components/ui/button";
import { FileReadToggle } from "@/components/FileReadToggle";
import { OpenInEditorButton } from "@/components/OpenInEditorButton";
import { OpenFileOnGitHubButton } from "@/components/OpenOnGitHub";
import { TooltipHint } from "@/components/ui/tooltip";
import { useCopyFeedback } from "@/lib/copy-feedback";
import { selectActiveSlice, useReviewStore } from "@/stores/review";

type HeaderSlotRenderer = NonNullable<CodeViewProps<DiffSlot>["renderHeaderPrefix"]>;

export const renderHeaderPrefix: HeaderSlotRenderer = (item) => <FileFoldToggle path={item.id} />;

export const renderHeaderMetadata: HeaderSlotRenderer = (item) => <FileReadToggle path={item.id} />;

export function useHeaderFilenameSuffix(files: readonly PatchFile[]): HeaderSlotRenderer {
  const binaryPaths = useMemo(
    () => new Set(files.filter((file) => file.isBinary).map((file) => file.path)),
    [files],
  );
  return useCallback<HeaderSlotRenderer>(
    (item) => <FileNameSuffix path={item.id} binary={binaryPaths.has(item.id)} />,
    [binaryPaths],
  );
}

type FileFoldToggleProps = { path: string };

const FileFoldToggle = memo(function FileFoldToggle({ path }: FileFoldToggleProps): ReactElement {
  const collapsed = useReviewStore(
    (state) => selectActiveSlice(state)?.collapsedFiles.has(path) ?? false,
  );
  const setFileCollapsed = useReviewStore((state) => state.setFileCollapsed);
  return (
    <TooltipHint content={collapsed ? "Expand file" : "Collapse file"} side="bottom" align="start">
      <Button
        variant="ghost"
        size="icon-xs"
        aria-expanded={!collapsed}
        aria-label={collapsed ? `Expand ${path}` : `Collapse ${path}`}
        className="text-text-muted"
        onClick={() => setFileCollapsed(path, !collapsed)}
      >
        {collapsed ? <ChevronRight /> : <ChevronDown />}
      </Button>
    </TooltipHint>
  );
});

type FileNameSuffixProps = { path: string; binary: boolean };

const FileNameSuffix = memo(function FileNameSuffix({
  path,
  binary,
}: FileNameSuffixProps): ReactElement {
  return (
    <span className="flex items-center gap-1">
      <CopyPathButton path={path} />
      <OpenInEditorButton path={path} hintSide="bottom" hintAlign="start" />
      <OpenFileOnGitHubButton path={path} />
      {binary ? <span className="text-xs text-text-muted">binary</span> : null}
    </span>
  );
});

type CopyPathButtonProps = { path: string };

function CopyPathButton({ path }: CopyPathButtonProps): ReactElement {
  const { copied, confirm } = useCopyFeedback();

  return (
    <TooltipHint content={copied ? "Path copied" : "Copy file path"} side="bottom" align="start">
      <Button
        variant="ghost"
        size="icon-xs"
        aria-label="Copy file path"
        className="text-text-muted"
        onClick={() => {
          navigator.clipboard.writeText(path).then(confirm, () => {});
        }}
      >
        {copied ? <Check /> : <Copy />}
      </Button>
    </TooltipHint>
  );
}
