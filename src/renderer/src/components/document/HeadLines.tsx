import { useContext, useMemo, type ReactElement } from "react";
import { FileDiff, type FileDiffProps } from "@pierre/diffs/react";
import type { ReferenceSpan } from "../../../../shared/markdown";
import type { LineSpan } from "../../../../shared/review";
import { focusSelection } from "@/lib/diff/slice";
import { useSurfaceAppearance } from "@/lib/diff/use-diff-options";
import { FIGURE_PADDING_PX, planExcerpt, reservedHeight } from "@/lib/document-figures";
import { DocumentFiguresContext } from "./context";
import { useHeadText } from "./use-head-text";

// Lines of a file as it stands at the review's head, drawn — the body a `<Code>` excerpt
// (`CodeExcerpt.tsx`) and the reader a reference outside the diff opens (`OutsideReference.tsx`)
// share, so the two cannot become two renderings of the same lines.
//
// Drawn by `@pierre/diffs`' `FileDiff`, in the pane's worker pool and appearance, as a hunk of
// context alone (`lib/diff/slice.ts`'s `headExcerpt` says why not `File`: it cannot number from
// line 20). Always unified: context is one column of code with its line numbers, and split
// would draw the same line twice side by side.
//
// Read through the window's memory of head files (`lib/head-files.ts`, held by `use-head-text.ts`),
// an external store, so this holds no state (`figures.test.ts`): it asks for its file on mount,
// through the preload bridge's `getFileContents` (the read the diff's context expander makes, and
// like it the one effect here), and draws whatever the store has — at its reserved height while
// the read is in flight.

/** The quiet line in place of lines that cannot be drawn, in the caption's ink. */
function Absent({ children }: { children: string }): ReactElement {
  return <p className="px-3 py-2 text-xs text-text-muted">{children}</p>;
}

type HeadLinesProps = {
  path: string;
  /** The lines, or null for the file's opening (`WHOLE_FILE_EXCERPT_LINES`). */
  span: ReferenceSpan | null;
  /** Lines among them to draw emphasised — a `<Code focus>`; absent for a reference's reader. */
  focus?: LineSpan | undefined;
};

export function HeadLines({ path, span, focus }: HeadLinesProps): ReactElement {
  const { head } = useContext(DocumentFiguresContext);
  const appearance = useSurfaceAppearance();
  const text = useHeadText(path);
  const plan = useMemo(() => planExcerpt(head, text, path, span), [head, text, path, span]);
  // An excerpt is context, which has a number on both sides; the new side's is the one drawn.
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

  // A value-returning switch with no `default`: a new plan is a compile error here, not lines
  // that silently draw nothing.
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
