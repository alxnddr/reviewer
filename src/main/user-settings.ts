import { defaultTheme } from "../shared/contracts";
import type { Settings } from "../shared/settings";
import { nativeTheme } from "electron";
import { readUserSettings, writeUserSettings } from "./settings";
import { applyThemeSelection } from "./theme";

export function getUserSettings(): Settings {
  return readUserSettings();
}

export function setUserSettings(next: Settings): void {
  applyThemeSelection(next.theme ?? defaultTheme(nativeTheme.shouldUseDarkColors));
  try {
    writeUserSettings(next);
  } catch (error) {
    console.error("Settings could not be persisted:", error);
  }
}
