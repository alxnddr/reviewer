import { useContext, useMemo, type ReactElement } from "react";
import { FileDiff } from "@pierre/diffs/react";
import type { LineSpan, ReviewSide } from "../../../../shared/review";
import { focusSelection, sliceDiffStyle, sliceRows } from "@/lib/diff/slice";
import { planSlice, type SlicePlan } from "@/lib/document-figures";
import { useUiPrefsStore } from "@/stores/ui-prefs";
import { DocumentFiguresContext } from "./context";
import { FigureCaption } from "./FigureCaption";
import { FigureNote } from "./FigureNote";
import type { TagProps } from "./tags";
import { useFigureOptions } from "./use-figure-options";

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
  const preference = useUiPrefsStore((state) => state.diffStyle);
  const style = plan.kind === "drawn" ? sliceDiffStyle(preference, plan.slice) : preference;
  const selection = useMemo(
    () => (plan.kind === "drawn" ? focusSelection(plan.slice.fileDiff, side, focus) : null),
    [plan, side, focus],
  );

  const { options, reserve } = useFigureOptions(style);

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
      return <FigureNote>These lines are not in the diff as it stands now.</FigureNote>;
    case "unavailable":
      return <FigureNote>The diff these lines come from is not loaded.</FigureNote>;
  }
}
