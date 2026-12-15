import { useContext, useMemo, type ReactElement } from "react";
import { FileDiff } from "@pierre/diffs/react";
import type { ReferenceSpan } from "../../../../shared/markdown";
import type { LineSpan } from "../../../../shared/review";
import { focusSelection } from "@/lib/diff/slice";
import { planExcerpt } from "@/lib/document-figures";
import { DocumentFiguresContext } from "./context";
import { FigureNote } from "./FigureNote";
import { useFigureOptions } from "./use-figure-options";
import { useHeadText } from "./use-head-text";

type HeadLinesProps = {
  path: string;
  span: ReferenceSpan | null;
  focus?: LineSpan | undefined;
};

export function HeadLines({ path, span, focus }: HeadLinesProps): ReactElement {
  const { head } = useContext(DocumentFiguresContext);
  const text = useHeadText(path);
  const { options, reserve } = useFigureOptions("unified");
  const plan = useMemo(() => planExcerpt(head, text, path, span), [head, text, path, span]);
  const selection = useMemo(
    () =>
      plan.kind === "drawn" ? focusSelection(plan.excerpt.fileDiff, "additions", focus) : null,
    [plan, focus],
  );

  switch (plan.kind) {
    case "loading":
      return <div aria-busy="true" style={{ minHeight: reserve(plan.rows) }} />;
    case "drawn":
      return (
        <>
          <div style={{ minHeight: reserve(plan.excerpt.rows) }}>
            <FileDiff
              fileDiff={plan.excerpt.fileDiff}
              options={options}
              {...(selection === null ? {} : { selectedLines: selection })}
            />
          </div>
          {plan.total !== null && (
            <FigureNote>{`The first ${plan.excerpt.rows} of ${plan.total} lines.`}</FigureNote>
          )}
        </>
      );
    case "absent":
      return <FigureNote>This file is not in the repository at the review’s head.</FigureNote>;
    case "binary":
      return <FigureNote>This file is binary — there are no lines to show.</FigureNote>;
    case "beyond":
      return (
        <FigureNote>
          {plan.lines === 0
            ? "This file is empty at the review’s head."
            : `These lines are past the end of the file, which has ${plan.lines} at the review’s head.`}
        </FigureNote>
      );
    case "unavailable":
      return (
        <FigureNote>
          {plan.why === "noCheckout"
            ? "There is no checkout to read these lines from."
            : "These lines could not be read from the repository."}
        </FigureNote>
      );
  }
}
