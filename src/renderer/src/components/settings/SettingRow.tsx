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

// One settings row: the label and its sentence on the left, the control on the right, and a
// Reset between them that only exists while the value is the reader's rather than the
// default. Takes what it shows as props — it is drawn once per entry, and the rule for rail
// rows (ReviewRail.tsx) holds here for the same reason.

type SettingRowProps = {
  entry: SettingEntry;
  /** What is applied right now. */
  resolved: ResolvedSettings;
  /** What is stored: the row is "modified" exactly when its key is present here. */
  stored: Settings;
  /** The monospace families installed here, for the font row (`lib/local-fonts`). */
  fonts: readonly string[];
  onChange: (patch: SettingsPatch) => void;
};

/** The control for an entry's kind, with the entry's own key folded into every change. The
 * switch has no default on purpose: a new kind in the catalog has to be drawn here before the
 * build passes. */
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
  // Not a setting: what main found of the reader's gh (`GitHubAccount`).
  if (entry.kind === "account") {
    return <GitHubAccount description={entry.description} />;
  }
  // Not a setting either: main keeps the line Review runs (`ReviewPressRow`).
  if (entry.kind === "agentCommand") {
    return <ReviewPressRow label={entry.label} description={entry.description} />;
  }
  // Nor this: main keeps the projects folders (`ProjectFoldersRow`).
  if (entry.kind === "projectFolders") {
    return <ProjectFoldersRow entry={entry} />;
  }
  const modified = stored[entry.key] !== undefined;
  // A setting whose row also says how main's check stands (`QueueWatchRow`).
  if (entry.kind === "watch") {
    return (
      <QueueWatchRow
        entry={entry}
        value={resolved.queueWatch}
        onChange={(value) => onChange(settingPatch(entry.key, value))}
      />
    );
  }
  // Its knobs sit under it, and it says what main did with them (`AutoReviewRow`).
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
  // A paragraph of text does not fit the column the other controls sit in: it goes under the
  // sentence, full width, and the row stacks.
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
