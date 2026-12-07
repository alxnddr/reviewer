import type { ReactElement } from "react";
import { Button } from "@/components/ui/button";
import { assertNever } from "../../../../shared/assert";
import type { ResolvedSettings, Settings, SettingsPatch } from "../../../../shared/settings";
import { settingPatch, type SettingEntry, type SettingKeyEntry } from "@/lib/settings-catalog";
import { GhLocationRow } from "@/components/settings/GhLocationRow";
import {
  BooleanControl,
  FontControl,
  LineControl,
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
  /** A sentence about the row's standing right now, under its description — the GitHub
   * username's "not needed while connected through gh". Null for nothing to add. */
  note: string | null;
  onChange: (patch: SettingsPatch) => void;
};

/** The control for an entry's kind, with the entry's own key folded into every change. The
 * switch has no default on purpose: a new kind in the catalog has to be drawn here before the
 * build passes. */
function control(
  entry: SettingKeyEntry,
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
    case "line":
      return (
        <LineControl
          value={resolved[entry.key]}
          placeholder={entry.placeholder}
          accept={entry.accept}
          invalid={entry.invalid}
          label={entry.label}
          // An emptied field is the reset: the key comes off the stored record.
          onChange={(value) => onChange(settingPatch(entry.key, value ?? undefined))}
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
  note,
  onChange,
}: SettingRowProps): ReactElement {
  // Not a setting: main keeps it, and the row asks main (`GhLocationRow`).
  if (entry.kind === "ghLocation") {
    return <GhLocationRow label={entry.label} description={entry.description} />;
  }
  const modified = stored[entry.key] !== undefined;
  // A paragraph of text does not fit the column the other controls sit in: it goes under the
  // sentence, full width, and the row stacks.
  const stacked = entry.kind === "text";
  return (
    <div
      className={
        stacked ? "flex flex-col gap-2 py-3" : "flex items-start justify-between gap-6 py-3"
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
        {note !== null && <p className="mt-1 text-sm leading-snug text-foreground">{note}</p>}
      </div>
      <div className={stacked ? "flex" : "flex shrink-0 items-center self-center"}>
        {control(entry, resolved, fonts, onChange)}
      </div>
    </div>
  );
}
