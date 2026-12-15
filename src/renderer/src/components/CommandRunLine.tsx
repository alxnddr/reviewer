import { useEffect, useState, type ReactElement } from "react";
import { Check, Copy } from "lucide-react";
import type { CommandTarget } from "../../../shared/agent-command-ipc";
import { SettingsPlaceLink } from "@/components/GitHubSettingsLink";
import { commandName, PULL_REQUEST_SETTINGS_PLACE } from "@/lib/agent-command-words";
import { runLine, type RunLine } from "@/lib/command-run-line";
import { useCopyFeedback } from "@/lib/copy-feedback";
import { cn } from "@/lib/utils";
import {
  runForTarget,
  runIsOut,
  useAgentCommandStore,
  type PressCommand,
} from "@/stores/agent-command";

// The one line under a press of Review once the reader has a command: on the start screen queue's
// row, in Review Pull Request…'s result, and under the overview's moved callout. It reads the pull
// request's latest run from the command store itself, by pull request, so a run started from the
// dialog shows on the queue's row too; what this surface's own press came to (a refusal, the
// copy it made instead) arrives as a prop. Its words are `lib/command-run-line.ts`'s, one test per
// row.
//
// **The program's last lines are shown as written**, in a faint block in the code font under the
// sentence, for a run that stopped with an error: they are the reader's own program's words
// (herdr's "no server", a script's usage line), the only thing that says why, and Reviewer has no
// better sentence for them. Main has already scrubbed them of control characters and cut them.
//
// **"Still running (34 s)" counts with a clock of its own**, a one-second tick that runs only
// while the run is out and the line is drawn. The app's coarse clock (`lib/use-coarse-now.ts`)
// ticks once a minute, which would leave the count at "10 s" for fifty seconds; every other surface
// that tells time does it in minutes and hours, so a faster tick is this line's alone. There is no
// timeout behind the count: the program is the reader's, and Stop is theirs to press.

type CommandRunLineProps = {
  target: CommandTarget;
  /** What this surface's last press came to, or null for none here. */
  press: PressCommand | null;
  /** Whether that press put the prompt on the clipboard. */
  onClipboard: boolean;
  /** The prompt that press built, for Copy prompt; null when this surface built none. */
  prompt: string | null;
  className?: string;
};

/** How often the count ticks while a run is out. */
const TICK_MS = 1000;

/** Now, ticking once a second while `active`. */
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
        // The program's own words: kept as they came, lines and all, and selectable.
        <pre className="max-h-24 overflow-y-auto rounded-md bg-foreground/5 px-2 py-1 font-mono text-2xs leading-4 whitespace-pre-wrap text-text-muted [font-variant-ligatures:none] select-text">
          {words.tail}
        </pre>
      )}
    </div>
  );
}

const LINK_CLASS =
  "inline-flex items-center gap-1 rounded-sm text-text-muted underline decoration-text-faint underline-offset-2 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring";

/** The sentence, with "Settings ▸ Pull requests" as the link there when it names it. */
function RunSentence({ words }: { words: RunLine }): ReactElement {
  const at = words.settingsLink ? words.sentence.indexOf(PULL_REQUEST_SETTINGS_PLACE) : -1;
  if (at === -1) {
    return <span>{words.sentence}</span>;
  }
  return (
    <span>
      {words.sentence.slice(0, at)}
      <SettingsPlaceLink section="github" place={PULL_REQUEST_SETTINGS_PLACE} />
      {words.sentence.slice(at + PULL_REQUEST_SETTINGS_PLACE.length)}
    </span>
  );
}

/** Copy, Copy again or Copy prompt: the prompt onto the clipboard, on the reader's press. */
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
        // A refused clipboard costs the check, like every copy in the app.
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
