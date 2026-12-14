import type { ReactElement } from "react";
import { Check } from "lucide-react";
import { useCopyFeedback } from "@/lib/copy-feedback";
import type { ConnectStep } from "@/lib/github-connection";
import { cn } from "@/lib/utils";

/** The two steps to gh, worded by `accountView`, each with its command to copy and type in
 * Terminal; Reviewer never runs one. Drawn by the start tab's connect panel and Settings ▸ GitHub. */
export function ConnectSteps({
  install,
  signIn,
}: {
  install: ConnectStep;
  signIn: ConnectStep;
}): ReactElement {
  return (
    <ol className="flex flex-col gap-2">
      <Step n={1} step={install} />
      <Step n={2} step={signIn} />
    </ol>
  );
}

function Step({ n, step }: { n: number; step: ConnectStep }): ReactElement {
  return (
    <li className="grid grid-cols-[22px_1fr_auto] items-center gap-2.5">
      <span
        aria-hidden="true"
        className={cn(
          "grid size-5 place-items-center rounded-full text-[11px] font-semibold",
          step.done
            ? "bg-diff-add-fg text-background"
            : "border-[1.5px] border-border-strong text-text-muted",
        )}
      >
        {step.done ? <Check className="size-3" strokeWidth={3} /> : n}
      </span>
      <span
        className={cn(
          "text-[13.5px]",
          step.done ? "text-text-muted line-through decoration-text-muted/50" : "text-foreground",
        )}
      >
        {step.label}
        {step.done && <span className="sr-only"> (done)</span>}
      </span>
      {step.command !== null && <CopyCommand command={step.command} />}
    </li>
  );
}

function CopyCommand({ command }: { command: string }): ReactElement {
  const { copied, confirm } = useCopyFeedback();
  return (
    <span className="inline-flex items-center gap-2 rounded-[7px] border border-border bg-popover py-[3px] pr-1 pl-[9px] font-mono text-xs text-foreground">
      <span className="select-text">{command}</span>
      <button
        type="button"
        aria-label={`Copy ${command}`}
        onClick={() => {
          navigator.clipboard.writeText(command).then(confirm, () => {});
        }}
        className="rounded-[5px] px-1.5 py-0.5 font-sans text-[11.5px] text-text-muted outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
      >
        {copied ? "Copied" : "Copy"}
      </button>
    </span>
  );
}
