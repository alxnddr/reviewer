import { useContext, useMemo, type ReactElement } from "react";
import { FileDiff, type FileDiffProps } from "@pierre/diffs/react";
import type { LineSpan, ReviewSide } from "../../../../shared/review";
import { focusSelection, sliceDiffStyle, sliceRows } from "@/lib/diff/slice";
import { useSurfaceAppearance } from "@/lib/diff/use-diff-options";
import {
  FIGURE_PADDING_PX,
  planSlice,
  reservedHeight,
  type SlicePlan,
} from "@/lib/document-figures";
import { useUiPrefsStore } from "@/stores/ui-prefs";
import { DocumentFiguresContext } from "./context";
import { FigureCaption } from "./FigureCaption";
import type { TagProps } from "./tags";

function Absent({ children }: { children: string }): ReactElement {
  return <p className="px-3 py-2 text-xs text-text-muted">{children}</p>;
}

export function DiffSlice({ attributes }: TagProps<"Diff">): ReactElement {
  const { files, links } = useContext(DocumentFiguresContext);
  const { path, span } = attributes.at;
  const plan = useMemo(() => planSlice(files, path, span), [files, path, span]);
  return (
    <figure className="overflow-hidden rounded-md border border-border bg-diff-surface">
      <FigureCaption title={attributes.title} places={[{ path, span }]} links={links} />
      <SliceLines plan={plan} side={span.side} focus={attributes.focus} />
    </figure>
  );
}

type SliceLinesProps = {
  plan: SlicePlan;
  side: ReviewSide;
  focus: LineSpan | undefined;
};

export function SliceLines({ plan, side, focus }: SliceLinesProps): ReactElement {
  const appearance = useSurfaceAppearance();
  const preference = useUiPrefsStore((state) => state.diffStyle);
  const style = plan.kind === "drawn" ? sliceDiffStyle(preference, plan.slice) : preference;
  const selection = useMemo(
    () => (plan.kind === "drawn" ? focusSelection(plan.slice.fileDiff, side, focus) : null),
    [plan, side, focus],
  );

  const options = useMemo(
    (): NonNullable<FileDiffProps<undefined>["options"]> => ({
      themeType: appearance.themeType,
      theme: appearance.theme,
      overflow: appearance.overflow,
      unsafeCSS: appearance.unsafeCSS,
      diffStyle: style,
      disableFileHeader: true,
      hunkSeparators: "simple",
    }),
    [appearance, style],
  );

  const reserve = (rows: number): number =>
    reservedHeight(rows, appearance.lineHeight, FIGURE_PADDING_PX);

  switch (plan.kind) {
    case "loading":
      return <div aria-busy="true" style={{ minHeight: reserve(plan.rows) }} />;
    case "drawn":
      return (
        <div style={{ minHeight: reserve(sliceRows(plan.slice, style)) }}>
          <FileDiff
            fileDiff={plan.slice.fileDiff}
            options={options}
            {...(selection === null ? {} : { selectedLines: selection })}
          />
        </div>
      );
    case "missing":
      return <Absent>These lines are not in the diff as it stands now.</Absent>;
    case "unavailable":
      return <Absent>The diff these lines come from is not loaded.</Absent>;
  }
}
