import { useContext, useMemo, type ReactElement } from "react";
import { FileDiff } from "@pierre/diffs/react";
import { sliceDiffStyle, sliceRows } from "@/lib/diff/slice";
import { compareSideText, compareSource, planCompare } from "@/lib/document-figures";
import { useUiPrefsStore } from "@/stores/ui-prefs";
import { DocumentFiguresContext } from "./context";
import { FigureCaption } from "./FigureCaption";
import type { TagProps } from "./tags";
import { FigureNote } from "./FigureNote";
import { useFigureOptions } from "./use-figure-options";
import { useHeadText } from "./use-head-text";

export function Comparison({ attributes }: TagProps<"Compare">): ReactElement {
  const { files, head, links } = useContext(DocumentFiguresContext);
  const preference = useUiPrefsStore((state) => state.diffStyle);
  const { left, right, mode } = attributes;

  const leftSource = useMemo(() => compareSource(files, left.path, left.span), [files, left]);
  const rightSource = useMemo(() => compareSource(files, right.path, right.span), [files, right]);
  const leftText = useHeadText(leftSource.kind === "head" ? left.path : null);
  const rightText = useHeadText(rightSource.kind === "head" ? right.path : null);
  const plan = useMemo(
    () =>
      planCompare(
        compareSideText(leftSource, head, leftText, left.path, left.span),
        compareSideText(rightSource, head, rightText, right.path, right.span),
        mode,
      ),
    [leftSource, rightSource, head, leftText, rightText, left, right, mode],
  );
  const style = plan.kind === "drawn" ? sliceDiffStyle(preference, plan.figure) : preference;

  const { options, reserve } = useFigureOptions(style);
  const { options: columnOptions } = useFigureOptions("unified", "wrap");

  const body = ((): ReactElement => {
    switch (plan.kind) {
      case "loading":
        return <div aria-busy="true" style={{ minHeight: reserve(plan.rows) }} />;
      case "drawn":
        return (
          <div style={{ minHeight: reserve(sliceRows(plan.figure, style)) }}>
            <FileDiff fileDiff={plan.figure.fileDiff} options={options} />
          </div>
        );
      case "columns":
        return (
          <div
            className="grid grid-cols-2 divide-x divide-border"
            style={{ minHeight: reserve(plan.columns.rows) }}
          >
            <div className="min-w-0">
              <FileDiff fileDiff={plan.columns.left.fileDiff} options={columnOptions} />
            </div>
            <div className="min-w-0">
              <FileDiff fileDiff={plan.columns.right.fileDiff} options={columnOptions} />
            </div>
          </div>
        );
      case "missing":
        return (
          <FigureNote>
            One of these ranges is not there to compare as the code stands now.
          </FigureNote>
        );
      case "unavailable":
        return (
          <FigureNote>
            {plan.why === "noCheckout"
              ? "There is no checkout to read these lines from."
              : "These lines could not be read."}
          </FigureNote>
        );
    }
  })();

  return (
    <figure className="overflow-hidden rounded-md border border-border bg-diff-surface">
      <FigureCaption
        title={attributes.title}
        places={[
          { path: left.path, span: left.span },
          { path: right.path, span: right.span },
        ]}
        links={links}
      />
      {body}
    </figure>
  );
}
