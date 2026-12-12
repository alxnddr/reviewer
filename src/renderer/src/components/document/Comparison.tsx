import { useContext, useMemo, type ReactElement } from "react";
import { FileDiff, type FileDiffProps } from "@pierre/diffs/react";
import { sliceDiffStyle, sliceRows } from "@/lib/diff/slice";
import { useSurfaceAppearance } from "@/lib/diff/use-diff-options";
import {
  FIGURE_PADDING_PX,
  compareSideText,
  compareSource,
  planCompare,
  reservedHeight,
} from "@/lib/document-figures";
import { useUiPrefsStore } from "@/stores/ui-prefs";
import { DocumentFiguresContext } from "./context";
import { FigureCaption } from "./FigureCaption";
import type { TagProps } from "./tags";
import { useHeadText } from "./use-head-text";

// `<Compare left='…' right='…' title='…' />` — two ranges drawn as a diff of one against the
// other: the function the change moved, beside what it was before the move; new code beside the
// existing code it was modelled on. The diff pane cannot draw either pair (it diffs a file
// against itself), so the patch is computed from the two ranges' lines (`lib/diff/slice.ts`'s
// `comparePatch`) and drawn as every figure is: `@pierre/diffs`' `FileDiff`, in the pane's worker
// pool and appearance, split or unified as the reader prefers — unified when only one side has
// changes, as a `<Diff>` slice is (`sliceDiffStyle`).
//
// Each side is read where the gate found it (`lib/document-figures.ts`'s `compareSource`): from
// the loaded diff when it sits inside a hunk — so a frozen review draws a moved function from its
// patch alone — else at the review's head (`use-head-text.ts`). Both reads are asked for on every
// render, a side read from the diff asking for nothing, because hooks are not conditional.
//
// `mode='side'` draws the same two ranges in two columns instead — no diff between them, each a
// hunk of context numbered where its lines are from (`lib/diff/slice.ts`'s `compareColumns`), so
// no `+`, `-` or tint, while the highlighter still colours the code. For a mapping or a rewrite
// into another shape, and for prose, a line diff is a wall of red beside a wall of green; two
// columns read left to right are what the author meant. Long lines wrap there whatever the
// reader's wrap setting: half a column of horizontal scroll per side hides exactly the ends of
// lines a reader is comparing, and the two columns' scrolls are not tied together.
//
// No state, like every figure: the height is reserved from the taller side before anything is
// read, and everything drawn is derived from the attributes, the diff and the head's memory.

/** The quiet line in place of lines that cannot be compared, in the caption's ink. */
function Absent({ children }: { children: string }): ReactElement {
  return <p className="px-3 py-2 text-xs text-text-muted">{children}</p>;
}

export function Comparison({ attributes }: TagProps<"Compare">): ReactElement {
  const { files, head, links } = useContext(DocumentFiguresContext);
  const appearance = useSurfaceAppearance();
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
  // A column is context alone — one gutter, nothing to split — and wraps (see the header).
  const columnOptions = useMemo(
    (): NonNullable<FileDiffProps<undefined>["options"]> => ({
      themeType: appearance.themeType,
      theme: appearance.theme,
      overflow: "wrap",
      unsafeCSS: appearance.unsafeCSS,
      diffStyle: "unified",
      disableFileHeader: true,
      hunkSeparators: "simple",
    }),
    [appearance],
  );

  const reserve = (rows: number): number =>
    reservedHeight(rows, appearance.lineHeight, FIGURE_PADDING_PX);

  // A value-returning switch with no `default`: a new plan is a compile error here, not a
  // figure that silently draws nothing.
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
        return <Absent>One of these ranges is not there to compare as the code stands now.</Absent>;
      case "unavailable":
        return (
          <Absent>
            {plan.why === "noCheckout"
              ? "There is no checkout to read these lines from."
              : "These lines could not be read."}
          </Absent>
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
