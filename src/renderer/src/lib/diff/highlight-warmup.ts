import {
  preloadHighlighter,
  type DiffsThemeNames,
  type HighlighterTypes,
  type SupportedLanguages,
  type ThemesType,
} from "@pierre/diffs";
import type { ThemeId } from "../../../../shared/contracts";
import { DEFAULT_DARK, DEFAULT_LIGHT, THEMES } from "../../../../shared/themes";

function shikiThemeFor(id: string): DiffsThemeNames {
  const meta = THEMES.find((theme) => theme.id === id);
  if (meta === undefined) {
    throw new Error(`no theme "${id}" in the curated set`);
  }
  return meta.shikiTheme;
}

export const DEFAULT_DIFF_THEME: ThemesType = {
  light: shikiThemeFor(DEFAULT_LIGHT),
  dark: shikiThemeFor(DEFAULT_DARK),
};

export function activeDiffThemePair(selection: ThemeId | null): ThemesType {
  const shiki =
    selection === null ? undefined : THEMES.find((theme) => theme.id === selection)?.shikiTheme;
  return shiki === undefined ? DEFAULT_DIFF_THEME : { light: shiki, dark: shiki };
}

export const ALL_DIFF_THEMES: DiffsThemeNames[] = [
  ...new Set(THEMES.map((theme) => theme.shikiTheme)),
];

// Pure-JS shiki engine: no wasm blob, no CSP surface.
export const HIGHLIGHT_ENGINE: HighlighterTypes = "shiki-js";

export const CORE_HIGHLIGHT_LANGUAGES: SupportedLanguages[] = [
  "typescript",
  "tsx",
  "javascript",
  "jsx",
  "json",
  "css",
  "markdown",
];

export function warmHighlighter(): void {
  void preloadHighlighter({
    themes: ALL_DIFF_THEMES,
    langs: CORE_HIGHLIGHT_LANGUAGES,
    preferredHighlighter: HIGHLIGHT_ENGINE,
  }).catch((error: unknown) => {
    console.error(
      "Highlighter warm-up failed; diffs fall back to per-view grammar resolution.",
      error,
    );
  });
}
