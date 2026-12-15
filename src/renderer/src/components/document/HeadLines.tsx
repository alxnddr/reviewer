import { useContext, useMemo, type ReactElement } from "react";
import { FileDiff, type FileDiffProps } from "@pierre/diffs/react";
import type { ReferenceSpan } from "../../../../shared/markdown";
import type { LineSpan } from "../../../../shared/review";
import { focusSelection } from "@/lib/diff/slice";
import { useSurfaceAppearance } from "@/lib/diff/use-diff-options";
import { FIGURE_PADDING_PX, planExcerpt, reservedHeight } from "@/lib/document-figures";
import { DocumentFiguresContext } from "./context";
import { useHeadText } from "./use-head-text";

function Absent({ children }: { children: string }): ReactElement {
  return <p className="px-3 py-2 text-xs text-text-muted">{children}</p>;
}

type HeadLinesProps = {
  path: string;
  span: ReferenceSpan | null;
  focus?: LineSpan | undefined;
};

export function HeadLines({ path, span, focus }: HeadLinesProps): ReactElement {
  const { head } = useContext(DocumentFiguresContext);
  const appearance = useSurfaceAppearance();
  const text = useHeadText(path);
  const plan = useMemo(() => planExcerpt(head, text, path, span), [head, text, path, span]);
  const selection = useMemo(
    () =>
      plan.kind === "drawn" ? focusSelection(plan.excerpt.fileDiff, "additions", focus) : null,
    [plan, focus],
  );

  const options = useMemo(
    (): NonNullable<FileDiffProps<undefined>["options"]> => ({
      themeType: appearance.themeType,
      theme: appearance.theme,
      overflow: appearance.overflow,
      unsafeCSS: appearance.unsafeCSS,
      diffStyle: "unified",
      disableFileHeader: true,
      hunkSeparators: "simple",
    }),
    [appearance],
  );

  const reserve = (rows: number): number =>
    reservedHeight(rows, appearance.lineHeight, FIGURE_PADDING_PX);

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
            <Absent>{`The first ${plan.excerpt.rows} of ${plan.total} lines.`}</Absent>
          )}
        </>
      );
    case "absent":
      return <Absent>This file is not in the repository at the review’s head.</Absent>;
    case "binary":
      return <Absent>This file is binary — there are no lines to show.</Absent>;
    case "beyond":
      return (
        <Absent>
          {plan.lines === 0
            ? "This file is empty at the review’s head."
            : `These lines are past the end of the file, which has ${plan.lines} at the review’s head.`}
        </Absent>
      );
    case "unavailable":
      return (
        <Absent>
          {plan.why === "noCheckout"
            ? "There is no checkout to read these lines from."
            : "These lines could not be read from the repository."}
        </Absent>
      );
  }
}
