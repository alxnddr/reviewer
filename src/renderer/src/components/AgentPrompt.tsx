import { type ReactElement, type ReactNode } from "react";
import { Check, Copy } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { GLASS_MUTED } from "@/components/Glass";
import { useCopyFeedback } from "@/lib/copy-feedback";
import { cn } from "@/lib/utils";

export const AGENT_REVIEW_COMMAND = "/code-review this branch against main";

export const AGENT_PROMPT_CLAUSE = "— then present the findings using the rvw CLI.";

export function AgentPromptBlock({
  label,
  note,
}: {
  label?: ReactNode;
  note?: ReactNode;
}): ReactElement {
  const { copied, confirm } = useCopyFeedback();

  return (
    <div className="flex flex-col gap-1.5">
      {label === undefined ? null : <p className="text-sm text-text-muted">{label}</p>}
      <p className="font-mono text-code leading-5 text-foreground select-text">
        <span className="text-text-faint">{AGENT_REVIEW_COMMAND}</span>
        <span className="mt-0.5 flex flex-wrap items-center gap-1.5">
          <span className="-ml-1.5 box-decoration-clone rounded bg-diff-add-bg px-1.5 py-0.5 text-foreground">
            {AGENT_PROMPT_CLAUSE}
          </span>
          <Button
            variant="ghost"
            size="xs"
            aria-label={copied ? "Clause copied" : "Copy the clause"}
            className={cn("shrink-0 rounded-full font-sans", GLASS_MUTED)}
            onClick={() => {
              navigator.clipboard.writeText(AGENT_PROMPT_CLAUSE).then(confirm, () => {});
            }}
          >
            {copied ? (
              <>
                <Check aria-hidden="true" className="text-diff-add-fg" />
                Copied
              </>
            ) : (
              <>
                <Copy aria-hidden="true" />
                Copy
              </>
            )}
          </Button>
        </span>
      </p>
      {note !== undefined && (
        <p className="px-0.5 text-sm leading-relaxed text-text-muted">{note}</p>
      )}
    </div>
  );
}

export function LocalBranchPrompt({
  className,
  children,
}: {
  className: string;
  children: ReactNode;
}): ReactElement {
  return (
    <Popover>
      <PopoverTrigger className={className}>{children}</PopoverTrigger>
      <PopoverContent side="top" align="start" className="w-[min(30rem,calc(100vw-3rem))] p-4">
        <AgentPromptBlock label="Ask your agent for a review the way you usually do, and add this:" />
      </PopoverContent>
    </Popover>
  );
}
