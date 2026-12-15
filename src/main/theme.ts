import { nativeTheme } from "electron";
import { defaultTheme, resolveTheme, type ThemeId } from "../shared/contracts";
import { THEMES } from "../shared/themes";
import { readSettings } from "./settings";

function currentSelection(): ThemeId {
  return readSettings().theme ?? defaultTheme(nativeTheme.shouldUseDarkColors);
}

export function getWindowBackground(): string {
  const { id } = resolveTheme(currentSelection());
  const meta = THEMES.find((theme) => theme.id === id);
  if (meta === undefined) {
    throw new Error("resolved theme is not in the curated set");
  }
  return meta.windowBackground;
}

export function applyPersistedTheme(): void {
  applyThemeSelection(currentSelection());
}

export function getThemeSelection(): ThemeId {
  return currentSelection();
}

export function applyThemeSelection(id: ThemeId): void {
  nativeTheme.themeSource = resolveTheme(id).appearance;
}
