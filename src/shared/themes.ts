import * as z from "zod";

export type ThemeAppearance = "light" | "dark";

export const THEME_IDS = [
  "pierre-light",
  "pierre-dark",
  "github-light",
  "github-dark",
  "dracula",
  "nord",
] as const;
export const ThemeId = z.enum(THEME_IDS);
export type ThemeId = z.infer<typeof ThemeId>;

type ThemeMeta = {
  readonly id: ThemeId;
  readonly label: string;
  readonly appearance: ThemeAppearance;
  readonly shikiTheme: string;
  readonly windowBackground: string;
};

export const THEME_TABLE: Record<ThemeId, Omit<ThemeMeta, "id">> = {
  "pierre-light": {
    label: "Pierre Light",
    appearance: "light",
    shikiTheme: "pierre-light",
    windowBackground: "#fafafa",
  },
  "pierre-dark": {
    label: "Pierre Dark",
    appearance: "dark",
    shikiTheme: "pierre-dark",
    windowBackground: "#141414",
  },
  "github-light": {
    label: "GitHub Light",
    appearance: "light",
    shikiTheme: "github-light",
    windowBackground: "#ffffff",
  },
  "github-dark": {
    label: "GitHub Dark",
    appearance: "dark",
    shikiTheme: "github-dark",
    windowBackground: "#24292e",
  },
  dracula: {
    label: "Dracula",
    appearance: "dark",
    shikiTheme: "dracula",
    windowBackground: "#282a36",
  },
  nord: {
    label: "Nord",
    appearance: "dark",
    shikiTheme: "nord",
    windowBackground: "#2e3440",
  },
};

export const THEMES: readonly ThemeMeta[] = THEME_IDS.map((id) => ({ id, ...THEME_TABLE[id] }));

export const DEFAULT_LIGHT: ThemeId = "pierre-light";
export const DEFAULT_DARK: ThemeId = "pierre-dark";

export type ResolvedTheme = {
  readonly id: ThemeId;
  readonly appearance: ThemeAppearance;
};

export function defaultTheme(systemDark: boolean): ThemeId {
  return systemDark ? DEFAULT_DARK : DEFAULT_LIGHT;
}

export function resolveTheme(id: ThemeId): ResolvedTheme {
  return { id, appearance: THEME_TABLE[id].appearance };
}
