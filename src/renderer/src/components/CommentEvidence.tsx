import { useState, type ReactElement } from "react";
import { ChevronDown, ChevronUp, FlaskConical } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Markdown } from "@/components/Markdown";
import { selectActiveSlice, useReviewStore } from "@/stores/review";

export function CommentEvidence({ evidence }: { evidence: string }): ReactElement {
  const [expanded, setExpanded] = useState(false);
  const pr = useReviewStore((state) => selectActiveSlice(state)?.reviewOrigin?.pr ?? null);

  return (
    <div>
      <Button
        variant="ghost"
        size="sm"
        aria-expanded={expanded}
        onClick={() => setExpanded((value) => !value)}
        className="h-9 w-full justify-start gap-1.5 rounded-none px-4 text-xs text-text-muted hover:bg-foreground/5 hover:text-foreground aria-expanded:bg-transparent aria-expanded:text-text-muted aria-expanded:hover:bg-foreground/5 aria-expanded:hover:text-foreground dark:hover:bg-foreground/5"
      >
        <FlaskConical aria-hidden="true" className="size-3.5" />
        Evidence
        {expanded ? (
          <ChevronUp aria-hidden="true" className="ml-auto size-3.5" />
        ) : (
          <ChevronDown aria-hidden="true" className="ml-auto size-3.5" />
        )}
      </Button>
      {expanded && (
        <Markdown
          text={evidence}
          github={pr}
          className="max-h-64 space-y-2 overflow-y-auto px-4 py-3 text-sm break-words text-text-muted select-text"
        />
      )}
    </div>
  );
}
