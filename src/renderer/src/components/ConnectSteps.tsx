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
    <ol className="flex flex-col divide-y divide-border">
      <Step n={1} step={install} />
      <Step n={2} step={signIn} />
    </ol>
  );
}

function Step({ n, step }: { n: number; step: ConnectStep }): ReactElement {
  return (
    <li className="grid min-h-12 grid-cols-[20px_1fr_auto] items-center gap-3 py-2">
      <span
        aria-hidden="true"
        className={cn(
          "grid size-5 place-items-center rounded-full text-2xs font-medium text-muted-foreground",
          !step.done && "border border-border-strong",
        )}
      >
        {step.done ? <Check className="size-4" /> : n}
      </span>
      <span className={cn("text-base", step.done ? "text-muted-foreground" : "text-foreground")}>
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
        className="rounded-[5px] px-1.5 py-0.5 font-sans text-2xs text-text-muted outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
      >
        {copied ? "Copied" : "Copy"}
      </button>
    </span>
  );
}
