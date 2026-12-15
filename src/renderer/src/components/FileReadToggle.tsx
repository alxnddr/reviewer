import { memo, type ReactElement } from "react";
import { Check } from "lucide-react";
import { Button } from "@/components/ui/button";
import { TooltipHint } from "@/components/ui/tooltip";
import { ShortcutHint } from "@/components/ui/kbd";
import { fileSignatures } from "@/lib/read-progress";
import { cn } from "@/lib/utils";
import { selectActiveSlice, useReviewStore } from "@/stores/review";

type FileReadToggleProps = { path: string };

export const FileReadToggle = memo(function FileReadToggle({
  path,
}: FileReadToggleProps): ReactElement | null {
  const readState = useReviewStore((state): "missing" | "read" | "unread" => {
    const slice = selectActiveSlice(state);
    if (slice === null || slice.diff.phase !== "loaded") {
      return "missing";
    }
    const signature = fileSignatures(slice.diff.files).get(path);
    if (signature === undefined) {
      return "missing";
    }
    return slice.readFiles.get(path) === signature ? "read" : "unread";
  });
  const focused = useReviewStore((state) => selectActiveSlice(state)?.selectedFilePath === path);
  const setFileRead = useReviewStore((state) => state.setFileRead);

  if (readState === "missing") {
    return null;
  }
  const read = readState === "read";
  const action = read ? "Mark unread" : "Mark read";

  return (
    <TooltipHint
      side="bottom"
      align="end"
      content={focused ? <ShortcutHint id="file.read" label={action} /> : action}
    >
      <Button
        variant="chrome"
        size="icon-xs"
        aria-pressed={read}
        aria-label={read ? `Mark ${path} unread` : `Mark ${path} read`}
        onClick={() => setFileRead(path, !read)}
      >
        <span
          aria-hidden="true"
          className={cn(
            "flex size-3.5 items-center justify-center rounded-[4px] border transition-colors duration-(--duration-fast)",
            read ? "border-foreground bg-foreground text-background" : "border-border",
          )}
        >
          {read && <Check className="size-2.5" strokeWidth={3} />}
        </span>
      </Button>
    </TooltipHint>
  );
});
