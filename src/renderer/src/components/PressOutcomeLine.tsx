import type { ReactElement } from "react";
import { Check, Copy } from "lucide-react";
import { TooltipHint } from "@/components/ui/tooltip";
import { useCopyFeedback } from "@/lib/copy-feedback";
import type { RefetchFailureWords } from "@/lib/pull-request-failure-message";
import { cn } from "@/lib/utils";

type FailedPressLineProps = { words: RefetchFailureWords; className: string };

export function FailedPressLine({ words, className }: FailedPressLineProps): ReactElement {
  return (
    <p role="status" className={cn(className, "text-xs leading-relaxed text-text-muted")}>
      <TooltipHint content={words.path} side="bottom" align="start">
        <span>{words.problem}</span>
      </TooltipHint>
      {words.remedy !== null && ` ${words.remedy}`}
    </p>
  );
}

type PromptPressLineProps = {
  prompt: string;
  onClipboard: boolean;
  notice: string | null;
  ready: string;
  className: string;
};

export function PromptPressLine({
  prompt,
  onClipboard,
  notice,
  ready,
  className,
}: PromptPressLineProps): ReactElement {
  const { copied, confirm } = useCopyFeedback();
  return (
    <p
      role="status"
      className={cn(className, "flex flex-wrap items-center gap-x-2 text-xs text-text-muted")}
    >
      <span>{onClipboard ? "Prompt copied. Paste it to your agent." : ready}</span>
      <button
        type="button"
        onClick={() => void navigator.clipboard.writeText(prompt).then(confirm, () => {})}
        className="inline-flex items-center gap-1 rounded-sm text-text-muted underline decoration-text-faint underline-offset-2 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
      >
        {copied ? (
          <Check aria-hidden="true" className="size-3" />
        ) : (
          <Copy aria-hidden="true" className="size-3" />
        )}
        {onClipboard ? "Copy again" : "Copy"}
      </button>
      {notice !== null && <span className="basis-full">{notice}</span>}
    </p>
  );
}
