import { useState, type ReactElement } from "react";
import { Radio } from "@base-ui/react/radio";
import { RadioGroup } from "@base-ui/react/radio-group";
import { AgentCommandRow } from "@/components/settings/AgentCommandRow";
import { Button } from "@/components/ui/button";
import { useAgentCommandStore } from "@/stores/agent-command";

// Settings ▸ GitHub's "When you press Review": copy a prompt, or run the reader's command. The
// choice is whether main keeps a command (`stores/agent-command.ts`), and Run a command opens the
// command's editor (`AgentCommandRow`), which keeps a line only once the reader confirms it in
// main's own dialog. Run stays chosen while the reader is writing a first line, which main does
// not know of until it is saved. While a line is saved, Copy a prompt is held and only Remove
// takes the line away: a radio changes on a stray click or arrow key, and the line it would drop
// was confirmed in a dialog.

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

  return (
    <div className="flex flex-col gap-2 py-3">
      <span className="text-base font-medium text-foreground">{label}</span>
      <RadioGroup
        aria-label={label}
        value={mode}
        disabled={busy !== null}
        onValueChange={(value) => setChosen(value === "run" ? "run" : "copy")}
        className="flex flex-col gap-3"
      >
        <Choice value="copy" title="Copy a prompt for your agent" disabled={saved}>
          Paste it into Claude Code, Codex, or any agent.
        </Choice>
        <Choice value="run" title="Run a command">
          {description}
        </Choice>
      </RadioGroup>
      {mode === "run" && (
        <div className="pl-7">
          <AgentCommandRow label="The command Review runs" />
          {saved && (
            <Button
              size="sm"
              variant="ghost"
              aria-label="Remove the command"
              className="mt-1 -ml-[11px] text-text-muted"
              disabled={busy !== null}
              onClick={() => {
                setChosen("copy");
                void remove();
              }}
            >
              Remove
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

function Choice({
  value,
  title,
  disabled = false,
  children,
}: {
  value: Mode;
  title: string;
  disabled?: boolean;
  children: string;
}): ReactElement {
  return (
    <label className="flex cursor-pointer items-start gap-3">
      <Radio.Root
        value={value}
        disabled={disabled}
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
