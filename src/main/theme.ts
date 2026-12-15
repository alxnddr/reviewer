import { nativeTheme } from "electron";
import { defaultTheme, resolveTheme, THEME_TABLE, type ThemeId } from "../shared/themes";
import { readSettings } from "./settings";

function currentSelection(): ThemeId {
  return readSettings().theme ?? defaultTheme(nativeTheme.shouldUseDarkColors);
}

export function getWindowBackground(): string {
  return THEME_TABLE[currentSelection()].windowBackground;
}

export function applyPersistedTheme(): void {
  applyThemeSelection(currentSelection());
}

export function applyThemeSelection(id: ThemeId): void {
  nativeTheme.themeSource = resolveTheme(id).appearance;
}
