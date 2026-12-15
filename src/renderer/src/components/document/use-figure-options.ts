import { useMemo } from "react";
import type { FileDiffProps } from "@pierre/diffs/react";
import { useSurfaceAppearance } from "@/lib/diff/use-diff-options";
import { FIGURE_PADDING_PX, reservedHeight } from "@/lib/document-figures";

type FigureOptions = NonNullable<FileDiffProps<undefined>["options"]>;

type FigureDiff = {
  options: FigureOptions;
  reserve: (rows: number) => number;
};

export function useFigureOptions(
  diffStyle: NonNullable<FigureOptions["diffStyle"]>,
  overflow?: FigureOptions["overflow"],
): FigureDiff {
  const appearance = useSurfaceAppearance();
  const options = useMemo(
    (): FigureOptions => ({
      themeType: appearance.themeType,
      theme: appearance.theme,
      overflow: overflow ?? appearance.overflow,
      unsafeCSS: appearance.unsafeCSS,
      diffStyle,
      disableFileHeader: true,
      hunkSeparators: "simple",
    }),
    [appearance, diffStyle, overflow],
  );
  return {
    options,
    reserve: (rows) => reservedHeight(rows, appearance.lineHeight, FIGURE_PADDING_PX),
  };
}
