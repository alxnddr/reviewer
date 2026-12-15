import { useSyncExternalStore } from "react";
import { resolveTheme, type ResolvedTheme } from "../../../shared/contracts";
import {
  diffLineHeightPx,
  SETTINGS_DEFAULTS,
  type ResolvedSettings,
} from "../../../shared/settings";

function applyResolvedTheme(resolved: ResolvedTheme): void {
  const root = document.documentElement;
  root.classList.add("no-transitions");
  root.dataset.theme = resolved.id;
  root.classList.toggle("dark", resolved.appearance === "dark");
  void getComputedStyle(root).backgroundColor;
  requestAnimationFrame(() => root.classList.remove("no-transitions"));
}

function applyTypography(resolved: ResolvedSettings): void {
  const style = document.documentElement.style;
  if (resolved.diffFontFamily === SETTINGS_DEFAULTS.diffFontFamily) {
    style.removeProperty("--code-font");
  } else {
    style.setProperty("--code-font", resolved.diffFontFamily);
  }
  style.setProperty("--diffs-font-size", `${resolved.diffFontSize}px`);
  style.setProperty("--diffs-line-height", `${diffLineHeightPx(resolved)}px`);
  style.setProperty("--diffs-tab-size", String(resolved.diffTabSize));
  style.setProperty(
    "--diffs-font-features",
    resolved.diffLigatures ? "normal" : '"liga" 0, "calt" 0',
  );
}

export function applySettings(next: ResolvedSettings, previous: ResolvedSettings | null): void {
  if (previous === null || previous.theme !== next.theme) {
    applyResolvedTheme(resolveTheme(next.theme));
  }
  applyTypography(next);
}

export function appliedThemeId(): string {
  return document.documentElement.dataset.theme ?? "";
}

export function appliedDark(): boolean {
  return document.documentElement.classList.contains("dark");
}

export function readPalette<T extends string>(tokens: readonly T[]): Partial<Record<T, string>> {
  const context = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  const colors: Partial<Record<T, string>> = {};
  if (context === null) {
    return colors;
  }
  const computed = getComputedStyle(document.documentElement);
  for (const token of tokens) {
    const authored = computed.getPropertyValue(`--${token}`).trim();
    context.fillStyle = "#000000";
    context.fillStyle = authored;
    const overBlack = context.fillStyle;
    context.fillStyle = "#ffffff";
    context.fillStyle = authored;
    if (authored === "" || context.fillStyle !== overBlack) {
      continue;
    }
    context.clearRect(0, 0, 1, 1);
    context.fillRect(0, 0, 1, 1);
    const [red = 0, green = 0, blue = 0, alpha = 0] = context.getImageData(0, 0, 1, 1).data;
    if (alpha === 255) {
      colors[token] =
        `#${[red, green, blue].map((byte) => byte.toString(16).padStart(2, "0")).join("")}`;
    }
  }
  return colors;
}

export function systemPrefersDark(): boolean {
  return window.matchMedia("(prefers-color-scheme: dark)").matches;
}

function subscribeToRootClass(onChange: () => void): () => void {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
  return () => observer.disconnect();
}

export function useEffectiveDark(): boolean {
  return useSyncExternalStore(subscribeToRootClass, () =>
    document.documentElement.classList.contains("dark"),
  );
}
