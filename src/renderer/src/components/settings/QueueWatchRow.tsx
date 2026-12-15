import { useEffect, type ReactElement } from "react";
import type { QueueWatchEvery } from "../../../../shared/settings";
import { WithSettingsLink } from "@/components/GitHubSettingsLink";
import { BooleanControl } from "@/components/settings/SettingControl";
import { queueWatchRowState, type QueueWatchRowState } from "@/lib/queue-watch-row";
import { deliverySentence, lastCheckSentence, pausedSentence } from "@/lib/queue-watch-words";
import type { WatchEntry } from "@/lib/settings-catalog";
import { useCoarseNow } from "@/lib/use-coarse-now";
import { useGitHubStore } from "@/stores/github";
import { useQueueWatchStore } from "@/stores/queue-watch";

const ON: QueueWatchEvery = "10m";

type QueueWatchRowProps = {
  entry: WatchEntry;
  value: QueueWatchEvery;
  onChange: (value: QueueWatchEvery | undefined) => void;
};

export function QueueWatchRow({ entry, value, onChange }: QueueWatchRowProps): ReactElement {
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
        <span className="text-base font-medium text-foreground">{entry.label}</span>
        <p className="mt-0.5 max-w-prose text-sm leading-snug text-text-muted">
          {entry.description}
        </p>
        <StateLines state={state} now={now} />
      </div>
      <div className="flex shrink-0 items-center pt-0.5">
        <BooleanControl
          value={value !== "off"}
          label={entry.label}
          onChange={(on) => onChange(on ? ON : undefined)}
        />
      </div>
    </div>
  );
}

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
