import { useEffect, type ReactElement } from "react";
import type { QueueWatchEvery } from "../../../../shared/settings";
import { WithSettingsLink } from "@/components/GitHubSettingsLink";
import { SelectControl } from "@/components/settings/SettingControl";
import { Button } from "@/components/ui/button";
import { queueWatchRowState, type QueueWatchRowState } from "@/lib/queue-watch-row";
import { deliverySentence, lastCheckSentence, pausedSentence } from "@/lib/queue-watch-words";
import type { WatchEntry } from "@/lib/settings-catalog";
import { useCoarseNow } from "@/lib/use-coarse-now";
import { useGitHubStore } from "@/stores/github";
import { useQueueWatchStore } from "@/stores/queue-watch";

// Settings ▸ Pull requests' "Check for new review requests": a setting like any other (the
// interval, through the settings store, with Reset), and under its sentence one line about how the
// check stands, which only main knows. The row reads main's status and the GitHub status itself, as
// `GhLocationRow` does, and asks main again each time it is drawn: `queue-watch:changed` is not
// sent when a check finds nothing new, so the status the window holds can be one check old.
// Which line it draws is `lib/queue-watch-row.ts`'s, the words `lib/queue-watch-words.ts`'s.
//
// **The build says whether it can show a notification** (`shared/developer-signed.ts`). macOS
// refuses one from a build not signed by its developer without asking the reader, and there is no
// way to ask macOS beforehand, so a line that said "macOS will ask" on this build would promise a
// banner that never comes. On this build the row says what happens instead, a bounce of the Dock
// icon and the New mark on the start page, and why, in the moment the reader turns the check on.
//
// The lines, by state: nothing while off or while main has not answered; why no check runs, with
// the link to the tab that fixes it (gh not connected, or a run exposed to another program); else
// how the reader will be told, and, fainter, when a check last finished.

type QueueWatchRowProps = {
  entry: WatchEntry;
  /** The interval as the settings store resolves it. */
  value: QueueWatchEvery;
  /** Whether the reader chose it, so Reset is offered. */
  modified: boolean;
  /** Stores a choice; undefined takes the key away, the row's Reset. */
  onChange: (value: QueueWatchEvery | undefined) => void;
};

export function QueueWatchRow({
  entry,
  value,
  modified,
  onChange,
}: QueueWatchRowProps): ReactElement {
  const status = useQueueWatchStore((state) => state.status);
  const github = useGitHubStore((state) => state.status);
  const now = useCoarseNow();

  useEffect(() => {
    void useQueueWatchStore.getState().load();
  }, []);

  const state = queueWatchRowState({ every: value, status, github });

  return (
    <div className="flex items-start justify-between gap-6 py-3">
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline gap-2">
          <span className="text-base font-medium text-foreground">{entry.label}</span>
          {modified && (
            <Button
              variant="ghost"
              size="sm"
              className="h-5 px-1.5 text-sm text-text-muted"
              aria-label={`Reset ${entry.label} to its default`}
              onClick={() => onChange(undefined)}
            >
              Reset
            </Button>
          )}
        </div>
        <p className="mt-0.5 max-w-prose text-sm leading-snug text-text-muted">
          {entry.description}
        </p>
        <StateLines state={state} now={now} />
      </div>
      <div className="flex shrink-0 items-center pt-0.5">
        <SelectControl
          value={value}
          options={entry.options}
          label={entry.label}
          onChange={(next) => onChange(next)}
        />
      </div>
    </div>
  );
}

/** What the row says under its sentence, by state. */
function StateLines({ state, now }: { state: QueueWatchRowState; now: Date }): ReactElement | null {
  switch (state.kind) {
    case "off":
    case "waiting":
      return null;
    case "paused":
      return (
        <p role="status" className="mt-2 max-w-prose text-sm leading-snug text-foreground">
          <WithSettingsLink text={pausedSentence(state.why)} />
        </p>
      );
    case "on":
      return (
        <div role="status" className="mt-2 max-w-prose">
          <p className="text-sm leading-snug text-foreground">{deliverySentence(state.delivery)}</p>
          <p className="mt-1 text-xs text-text-faint">{lastCheckSentence(state.lastCheck, now)}</p>
        </div>
      );
  }
}
