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

/** What every surface Pierre draws for this app looks like, whatever it shows: the theme pair
 * and which side of it to paint, wrap or scroll, the row height, and the two corrections in
 * `DIFF_UNSAFE_CSS`. One hook, read by the diff pane (`useDiffOptions`) and by the figures the
 * document tier draws (`components/document/`), so a slice of the diff in the overview and the
 * same lines in the pane cannot drift into two looks. `lineHeight` is the row height in pixels,
 * which the pane hands its virtualizer and a figure reserves its height from. */
export type SurfaceAppearance = Required<
  Pick<BaseCodeOptions, "themeType" | "theme" | "overflow" | "unsafeCSS">
> & { lineHeight: number };

export function useSurfaceAppearance(): SurfaceAppearance {
  const dark = useEffectiveDark();
  const themeSelection = useSettingsStore((state) => state.resolved.theme);
  const wrap = useSettingsStore((state) => state.resolved.diffWrap);
  // The row height the settings put on `--diffs-line-height` (lib/apply-settings). Pierre's
  // virtualizer estimates a row at 20px until it has measured one; handing it the real
  // height keeps the scroll math honest at other sizes instead of drifting until measured.
  const lineHeight = useSettingsStore((state) =>
    diffLineHeightPx({
      diffFontSize: state.resolved.diffFontSize,
      diffLineHeight: state.resolved.diffLineHeight,
    }),
  );
  return useMemo(
    (): SurfaceAppearance => ({
      // themeType picks which side of the pool's light/dark pair this view paints, so it follows the
      // shell's appearance. `theme` mirrors the pool's active pair, but NOT to tokenize (a per-view
      // theme is disregarded once a worker pool is in use — the pool owns tokenizing, DiffThemeSync):
      // it is the render trigger for a same-appearance switch. Pierre's onThemeChange only invalidates
      // the element pool and never renders, so pushing a new pool theme alone leaves a mounted view
      // untouched when themeType doesn't change (dark→dark). Carrying the pair here makes the view's
      // options unequal across that switch, so it re-renders and re-highlights off the pool's new theme.
      themeType: dark ? "dark" : "light",
      theme: activeDiffThemePair(themeSelection),
      overflow: wrap ? "wrap" : "scroll",
      unsafeCSS: DIFF_UNSAFE_CSS,
      lineHeight,
    }),
    [dark, themeSelection, wrap, lineHeight],
  );
}

/** Everything the diff surface is configured with, in one object. Assembled here rather
 * than in the view because it is where the appearance stores meet the surface: the view
 * itself neither reads nor renders anything from them.
 *
 * enableGutterUtility surfaces the add affordance on line hover; its click is
 * wired through renderGutterUtility (Pierre rejects pairing that render
 * hook with onGutterUtilityClick — only one gutter API at a time).
 * enableLineSelection lets a gutter drag pick a multi-line range; the `+` reads
 * that selection at click time to add on a range. onLineSelected is left unwired
 * on purpose — it fires on a plain click, so wiring it to open the editor would
 * hijack every stray click; the `+` stays the one deliberate commit gesture. */
export function useDiffOptions(
  diffStyle: DiffStyle,
  /** Loads full file text so Pierre can expand unchanged context around a hunk;
   * null when no live repo backs the diff (a frozen artifact) or the selection
   * has no two readable refs — the expander is then off and no git read fires. */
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
      // Context expansion: the loader is null unless a live repo backs the diff,
      // so a frozen artifact gets no expander and never fires a git read.
      ...expansionOptions(loadDiffFiles),
    }),
    [appearance, diffStyle, loadDiffFiles],
  );
}
