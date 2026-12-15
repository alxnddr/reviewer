import type { ReactElement } from "react";
import { Button } from "@/components/ui/button";
import { assertNever } from "../../../../shared/assert";
import type { ResolvedSettings, Settings, SettingsPatch } from "../../../../shared/settings";
import {
  settingPatch,
  type AutoReviewEntry,
  type SettingEntry,
  type SettingKeyEntry,
  type WatchEntry,
} from "@/lib/settings-catalog";
import { AutoReviewRow } from "@/components/settings/AutoReviewRow";
import { GitHubAccount } from "@/components/settings/GitHubAccount";
import { ProjectFoldersRow } from "@/components/settings/ProjectFoldersRow";
import { QueueWatchRow } from "@/components/settings/QueueWatchRow";
import { ReviewPressRow } from "@/components/settings/ReviewPressRow";
import {
  BooleanControl,
  FontControl,
  NumberControl,
  SelectControl,
  TextControl,
} from "@/components/settings/SettingControl";

type SettingRowProps = {
  entry: SettingEntry;
  resolved: ResolvedSettings;
  stored: Settings;
  fonts: readonly string[];
  onChange: (patch: SettingsPatch) => void;
};

function control(
  entry: Exclude<SettingKeyEntry, WatchEntry | AutoReviewEntry>,
  resolved: ResolvedSettings,
  fonts: readonly string[],
  onChange: (patch: SettingsPatch) => void,
): ReactElement {
  switch (entry.kind) {
    case "select":
      return (
        <SelectControl
          value={resolved[entry.key]}
          options={entry.options}
          label={entry.label}
          onChange={(value) => onChange(settingPatch(entry.key, value))}
        />
      );
    case "number":
      return (
        <NumberControl
          value={resolved[entry.key]}
          range={entry.range}
          unit={entry.unit}
          label={entry.label}
          onChange={(value) => onChange(settingPatch(entry.key, value))}
        />
      );
    case "font":
      return (
        <FontControl
          value={resolved[entry.key]}
          fonts={fonts}
          label={entry.label}
          onChange={(value) => onChange(settingPatch(entry.key, value))}
        />
      );
    case "boolean":
      return (
        <BooleanControl
          value={resolved[entry.key]}
          label={entry.label}
          onChange={(value) => onChange(settingPatch(entry.key, value))}
        />
      );
    case "text":
      return (
        <TextControl
          value={resolved[entry.key]}
          placeholders={entry.placeholders}
          maxLength={entry.maxLength}
          label={entry.label}
          onChange={(value) => onChange(settingPatch(entry.key, value))}
        />
      );
    default:
      return assertNever(entry);
  }
}

export function SettingRow({
  entry,
  resolved,
  stored,
  fonts,
  onChange,
}: SettingRowProps): ReactElement {
  if (entry.kind === "account") {
    return <GitHubAccount description={entry.description} />;
  }
  if (entry.kind === "agentCommand") {
    return <ReviewPressRow label={entry.label} description={entry.description} />;
  }
  if (entry.kind === "projectFolders") {
    return <ProjectFoldersRow entry={entry} />;
  }
  const modified = stored[entry.key] !== undefined;
  if (entry.kind === "watch") {
    return (
      <QueueWatchRow
        entry={entry}
        value={resolved.queueWatch}
        onChange={(value) => onChange(settingPatch(entry.key, value))}
      />
    );
  }
  if (entry.kind === "autoReview") {
    return (
      <AutoReviewRow
        entry={entry}
        value={resolved.autoReview}
        stored={stored.autoReview}
        watch={resolved.queueWatch}
        onChange={(value) => onChange(settingPatch(entry.key, value))}
      />
    );
  }
  const stacked = entry.kind === "text";
  return (
    <div
      className={
        stacked ? "flex flex-col gap-2 py-3.5" : "flex items-start justify-between gap-6 py-3.5"
      }
    >
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline gap-2">
          <span className="text-base font-medium text-foreground">{entry.label}</span>
          {modified && (
            <Button
              variant="ghost"
              size="sm"
              className="h-5 px-1.5 text-sm text-text-muted"
              aria-label={`Reset ${entry.label} to its default`}
              onClick={() => onChange(settingPatch(entry.key, undefined))}
            >
              Reset
            </Button>
          )}
        </div>
        <p className="mt-0.5 max-w-prose text-sm leading-snug text-text-muted">
          {entry.description}
        </p>
      </div>
      <div className={stacked ? "flex" : "flex shrink-0 items-center self-center"}>
        {control(entry, resolved, fonts, onChange)}
      </div>
    </div>
  );
}
