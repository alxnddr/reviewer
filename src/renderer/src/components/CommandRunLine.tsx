import { useEffect, useState, type ReactElement } from "react";
import { Check, Copy } from "lucide-react";
import type { CommandTarget } from "../../../shared/agent-command-ipc";
import { SettingsPlaceLink } from "@/components/GitHubSettingsLink";
import { commandName } from "@/lib/agent-command-words";
import { GITHUB_SETTINGS_PLACE } from "@/lib/github-failure-message";
import { runLine, type RunLine } from "@/lib/command-run-line";
import { useCopyFeedback } from "@/lib/copy-feedback";
import { cn } from "@/lib/utils";
import {
  runForTarget,
  runIsOut,
  useAgentCommandStore,
  type PressCommand,
} from "@/stores/agent-command";

type CommandRunLineProps = {
  target: CommandTarget;
  press: PressCommand | null;
  onClipboard: boolean;
  prompt: string | null;
  className?: string;
};

const TICK_MS = 1000;

function useSecondTick(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) {
      return;
    }
    setNow(Date.now());
    const id = window.setInterval(() => setNow(Date.now()), TICK_MS);
    return () => window.clearInterval(id);
  }, [active]);
  return now;
}

export function CommandRunLine({
  target,
  press,
  onClipboard,
  prompt,
  className,
}: CommandRunLineProps): ReactElement | null {
  const run = useAgentCommandStore((state) => runForTarget(state.runs, target));
  const status = useAgentCommandStore((state) => state.status);
  const stop = useAgentCommandStore((state) => state.stop);
  const now = useSecondTick(runIsOut(run));
  const words = runLine({
    run,
    press,
    onClipboard,
    name: status === null ? { program: null } : commandName(status),
    now,
  });
  if (words === null) {
    return null;
  }
  return (
    <div role="status" className={cn("flex flex-col gap-1 text-xs text-text-muted", className)}>
      <p className="flex flex-wrap items-center gap-x-2">
        <RunSentence words={words} />
        {words.stop && (
          <button type="button" className={LINK_CLASS} onClick={() => void stop(target)}>
            Stop
          </button>
        )}
        {words.copy !== null && prompt !== null && <CopyLink copy={words.copy} prompt={prompt} />}
      </p>
      {words.tail !== null && (
        <pre className="max-h-24 overflow-y-auto rounded-md bg-foreground/5 px-2 py-1 font-mono text-2xs leading-4 whitespace-pre-wrap text-text-muted [font-variant-ligatures:none] select-text">
          {words.tail}
        </pre>
      )}
    </div>
  );
}

const LINK_CLASS =
  "inline-flex items-center gap-1 rounded-sm text-text-muted underline decoration-text-faint underline-offset-2 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring";

function RunSentence({ words }: { words: RunLine }): ReactElement {
  const at = words.settingsLink ? words.sentence.indexOf(GITHUB_SETTINGS_PLACE) : -1;
  if (at === -1) {
    return <span>{words.sentence}</span>;
  }
  return (
    <span>
      {words.sentence.slice(0, at)}
      <SettingsPlaceLink section="github" place={GITHUB_SETTINGS_PLACE} />
      {words.sentence.slice(at + GITHUB_SETTINGS_PLACE.length)}
    </span>
  );
}

function CopyLink({
  copy,
  prompt,
}: {
  copy: NonNullable<RunLine["copy"]>;
  prompt: string;
}): ReactElement {
  const { copied, confirm } = useCopyFeedback();
  return (
    <button
      type="button"
      className={LINK_CLASS}
      onClick={() => {
        navigator.clipboard.writeText(prompt).then(confirm, () => {});
      }}
    >
      {copied ? (
        <Check aria-hidden="true" className="size-3" />
      ) : (
        <Copy aria-hidden="true" className="size-3" />
      )}
      {copyWord(copy)}
    </button>
  );
}

function copyWord(copy: NonNullable<RunLine["copy"]>): string {
  switch (copy) {
    case "copy":
      return "Copy";
    case "copyAgain":
      return "Copy again";
    case "copyPrompt":
      return "Copy prompt";
  }
}
