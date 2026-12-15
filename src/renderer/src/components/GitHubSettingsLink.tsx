import type { ReactElement } from "react";
import { GITHUB_SETTINGS_PLACE, settingsLinkParts } from "@/lib/github-failure-message";
import type { SettingGroupId } from "@/lib/settings-catalog";
import { useSettingsStore } from "@/stores/settings";

type SettingsLinkProps = {
  onBeforeOpen?: () => void;
};

type SettingsPlaceLinkProps = SettingsLinkProps & {
  section: SettingGroupId;
  place: string;
};

export function SettingsPlaceLink({
  section,
  place,
  onBeforeOpen,
}: SettingsPlaceLinkProps): ReactElement {
  const openDialog = useSettingsStore((state) => state.openDialog);
  return (
    <button
      type="button"
      className="cursor-pointer rounded-sm text-foreground underline decoration-border underline-offset-2 outline-none hover:decoration-foreground focus-visible:decoration-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
      onClick={() => {
        onBeforeOpen?.();
        openDialog(section);
      }}
    >
      {place}
    </button>
  );
}

export function GitHubSettingsLink({ onBeforeOpen }: SettingsLinkProps): ReactElement {
  return (
    <SettingsPlaceLink
      section="github"
      place={GITHUB_SETTINGS_PLACE}
      {...(onBeforeOpen === undefined ? {} : { onBeforeOpen })}
    />
  );
}

export function WithSettingsLink({
  text,
  onBeforeOpen,
}: SettingsLinkProps & { text: string }): ReactElement | string {
  const parts = settingsLinkParts(text);
  return parts === null ? (
    text
  ) : (
    <>
      {parts.before}
      <GitHubSettingsLink {...(onBeforeOpen === undefined ? {} : { onBeforeOpen })} />
      {parts.after}
    </>
  );
}
