import { useState, type ReactElement } from "react";
import { Radio } from "@base-ui/react/radio";
import { RadioGroup } from "@base-ui/react/radio-group";
import { AgentCommandRow } from "@/components/settings/AgentCommandRow";
import { useAgentCommandStore } from "@/stores/agent-command";

// Settings ▸ GitHub's "When you press Review": copy a prompt, or run the reader's command. The
// choice is whether main keeps a command (`stores/agent-command.ts`), so Copy a prompt removes the
// saved one and Run a command opens the command's editor (`AgentCommandRow`), which keeps a line
// only once the reader confirms it in main's own dialog. Run stays chosen while the reader is
// writing a first line, which main does not know of until it is saved.

type Mode = "copy" | "run";

export function ReviewPressRow({
  label,
  description,
}: {
  label: string;
  description: string;
}): ReactElement {
  const status = useAgentCommandStore((state) => state.status);
  const busy = useAgentCommandStore((state) => state.busy);
  const remove = useAgentCommandStore((state) => state.remove);
  const saved = status !== null && (status.command !== null || status.refused !== null);
  const [chosen, setChosen] = useState<Mode | null>(null);
  const mode: Mode = saved ? "run" : (chosen ?? "copy");

  const choose = (next: Mode): void => {
    setChosen(next);
    if (next === "copy" && saved) {
      void remove();
    }
  };

  return (
    <div className="flex flex-col gap-2 py-3">
      <span className="text-base font-medium text-foreground">{label}</span>
      <RadioGroup
        aria-label={label}
        value={mode}
        disabled={busy !== null}
        onValueChange={(value) => choose(value === "run" ? "run" : "copy")}
        className="flex flex-col gap-3"
      >
        <Choice value="copy" title="Copy a prompt for your agent">
          Paste it into Claude Code, Codex, or any agent.
        </Choice>
        <Choice value="run" title="Run a command">
          {description}
        </Choice>
      </RadioGroup>
      {mode === "run" && (
        <div className="pl-7">
          <AgentCommandRow label="The command Review runs" />
        </div>
      )}
    </div>
  );
}

function Choice({
  value,
  title,
  children,
}: {
  value: Mode;
  title: string;
  children: string;
}): ReactElement {
  return (
    <label className="flex cursor-pointer items-start gap-3">
      <Radio.Root
        value={value}
        className="mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full border border-input outline-none focus-visible:ring-3 focus-visible:ring-ring/50 data-checked:border-primary data-checked:bg-primary data-disabled:opacity-50"
      >
        <Radio.Indicator className="size-1.5 rounded-full bg-background" />
      </Radio.Root>
      <span className="min-w-0">
        <span className="block text-base text-foreground">{title}</span>
        <span className="mt-0.5 block max-w-prose text-sm leading-snug text-text-muted">
          {children}
        </span>
      </span>
    </label>
  );
}
