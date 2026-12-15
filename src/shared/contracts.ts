import * as z from "zod";
import { EDITOR_CHOICES, EDITOR_IDS } from "./editors";
import { DEFAULT_DARK, DEFAULT_LIGHT, THEME_IDS, THEMES } from "./themes";
import type { ThemeAppearance } from "./themes";

export type { ThemeAppearance } from "./themes";

export const EditorId = z.enum(EDITOR_IDS);
export type EditorId = z.infer<typeof EditorId>;

export const EditorChoice = z.enum(EDITOR_CHOICES);
export type EditorChoice = z.infer<typeof EditorChoice>;

export const ThemeId = z.enum(THEME_IDS);
export type ThemeId = z.infer<typeof ThemeId>;

export type ResolvedTheme = {
  readonly id: ThemeId;
  readonly appearance: ThemeAppearance;
};

export function defaultTheme(systemDark: boolean): ThemeId {
  return systemDark ? DEFAULT_DARK : DEFAULT_LIGHT;
}

export function resolveTheme(id: ThemeId): ResolvedTheme {
  const meta =
    THEMES.find((theme) => theme.id === id) ?? THEMES.find((theme) => theme.id === DEFAULT_LIGHT);
  if (meta === undefined) {
    throw new Error("theme set is missing its default light theme");
  }
  return { id: meta.id, appearance: meta.appearance };
}
