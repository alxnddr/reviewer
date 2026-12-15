import { useMemo } from "react";
import type { BaseCodeOptions, CodeViewOptions, FileDiffContentsLoader } from "@pierre/diffs";
import type { DiffSlot } from "../../../../shared/diff/comment-annotations";
import { expansionOptions } from "./expand-context";
import { activeDiffThemePair } from "./highlight-warmup";
import { DIFF_LAYOUT, DIFF_UNSAFE_CSS } from "./surface-style";
import { diffLineHeightPx } from "../../../../shared/settings";
import { useEffectiveDark } from "../apply-settings";
import type { DiffStyle } from "@/stores/ui-prefs";
import { useSettingsStore } from "@/stores/settings";

export type SurfaceAppearance = Required<
  Pick<BaseCodeOptions, "themeType" | "theme" | "overflow" | "unsafeCSS">
> & { lineHeight: number };

export function useSurfaceAppearance(): SurfaceAppearance {
  const dark = useEffectiveDark();
  const themeSelection = useSettingsStore((state) => state.resolved.theme);
  const wrap = useSettingsStore((state) => state.resolved.diffWrap);
  const lineHeight = useSettingsStore((state) =>
    diffLineHeightPx({
      diffFontSize: state.resolved.diffFontSize,
      diffLineHeight: state.resolved.diffLineHeight,
    }),
  );
  return useMemo(
    (): SurfaceAppearance => ({
      themeType: dark ? "dark" : "light",
      theme: activeDiffThemePair(themeSelection),
      overflow: wrap ? "wrap" : "scroll",
      unsafeCSS: DIFF_UNSAFE_CSS,
      lineHeight,
    }),
    [dark, themeSelection, wrap, lineHeight],
  );
}

export function useDiffOptions(
  diffStyle: DiffStyle,
  loadDiffFiles: FileDiffContentsLoader | null,
): CodeViewOptions<DiffSlot> {
  const appearance = useSurfaceAppearance();

  return useMemo(
    (): CodeViewOptions<DiffSlot> => ({
      themeType: appearance.themeType,
      theme: appearance.theme,
      diffStyle,
      overflow: appearance.overflow,
      itemMetrics: { lineHeight: appearance.lineHeight },
      stickyHeaders: true,
      layout: DIFF_LAYOUT,
      hunkSeparators: "line-info",
      unsafeCSS: appearance.unsafeCSS,
      enableGutterUtility: true,
      enableLineSelection: true,
      ...expansionOptions(loadDiffFiles),
    }),
    [appearance, diffStyle, loadDiffFiles],
  );
}
