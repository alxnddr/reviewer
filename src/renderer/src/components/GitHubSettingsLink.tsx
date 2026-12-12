import type { ReactElement } from "react";
import { GITHUB_SETTINGS_PLACE, settingsLinkParts } from "@/lib/github-failure-message";
import type { SettingGroupId } from "@/lib/settings-catalog";
import { useSettingsStore } from "@/stores/settings";

// "Settings ▸ GitHub" as a link to that tab, wherever a sentence sends the reader there: a
// failure that needs a sign-in, the line that says why Post is missing, the identity block's
// "GitHub didn't show this pull request". The sentence stays one string from
// `lib/github-failure-message.ts` and friends; this only draws the place it names as a link, so
// the words and the link cannot drift apart.
//
// A button, not an anchor: it opens a dialog in this window, not a page.

type SettingsLinkProps = {
  /** Called first, for a link inside another dialog: that one closes so Settings is not opened
   * under it. Its store keeps what it held, so reopening it finds it as it was. */
  onBeforeOpen?: () => void;
};

type SettingsPlaceLinkProps = SettingsLinkProps & {
  /** The tab it opens. */
  section: SettingGroupId;
  /** The place as the sentence names it: `Settings ▸ Pull requests`. */
  place: string;
};

/** A place in Settings named in a sentence, opening the dialog on its tab. */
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

/** The place itself, opening Settings on the GitHub tab. */
export function GitHubSettingsLink({ onBeforeOpen }: SettingsLinkProps): ReactElement {
  return (
    <SettingsPlaceLink
      section="github"
      place={GITHUB_SETTINGS_PLACE}
      {...(onBeforeOpen === undefined ? {} : { onBeforeOpen })}
    />
  );
}

/** A sentence with the place it names drawn as the link — or the sentence as it is, when it
 * names none. */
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
