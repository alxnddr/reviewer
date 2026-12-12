import { useContext, useMemo, type ReactElement } from "react";
import { FileDiff, type FileDiffProps } from "@pierre/diffs/react";
import { focusSelection, sliceDiffStyle, sliceRows } from "@/lib/diff/slice";
import { useSurfaceAppearance } from "@/lib/diff/use-diff-options";
import { FIGURE_PADDING_PX, planSlice, reservedHeight } from "@/lib/document-figures";
import { useUiPrefsStore } from "@/stores/ui-prefs";
import { DocumentFiguresContext } from "./context";
import { FigureCaption } from "./FigureCaption";
import type { TagProps } from "./tags";

// `<Diff at='path:12-30' title='…' />` — a slice of the change set into the document. The
// author says which lines; the app draws them with the diff pane's own surface: `@pierre/diffs`'
// `FileDiff`, inside the worker pool the pane renders through (`DiffWorkerPool`, which wraps the
// whole window), in the reader's theme, row height, wrap and split ⇄ unified choice
// (`useSurfaceAppearance`, `stores/ui-prefs.ts`). A slice that looked like anything else would
// be a second rendering of code for the reader to learn, and a worse one.
//
// What is drawn is a patch the app writes for the range and parses (`lib/diff/slice.ts` says
// why it is never an edited copy of the file's metadata), cut from the session's *loaded* diff —
// re-derived from git, or the artifact's own embedded patch for a frozen review, which is the
// same `diff.files` either way — so a frozen review draws its slices from its patch with no git
// at all. No file header (the caption above says where the lines are from, in the app's words),
// no hunk separators (a slice is one hunk, and `simple` draws none before the first), no
// gutter `+` and no selection the reader can make: a figure is read, not annotated. The one
// selection it draws is the author's — `focus`, the lines to emphasise, drawn as Pierre's own
// selected-line highlight (`lib/diff/slice.ts`'s `focusSelection` says why it is checked first).
//
// No state. The figure's height is reserved from its row count before Pierre has drawn a row
// (`lib/document-figures.ts` says why the overview needs that), and everything it shows is
// derived from its attributes and the diff on each render, so leaving the overview and coming
// back finds it exactly as it was with nothing to remember.

/** What the figure says in place of lines it cannot draw — quiet, in the caption's ink, because
 * the prose around it still reads and the place in the caption still names the code. */
function Absent({ children }: { children: string }): ReactElement {
  return <p className="px-3 py-2 text-xs text-text-muted">{children}</p>;
}

export function DiffSlice({ attributes }: TagProps<"Diff">): ReactElement {
  const { files, links } = useContext(DocumentFiguresContext);
  const appearance = useSurfaceAppearance();
  const preference = useUiPrefsStore((state) => state.diffStyle);
  const { path, span } = attributes.at;
  const plan = useMemo(() => planSlice(files, path, span), [files, path, span]);
  const style = plan.kind === "drawn" ? sliceDiffStyle(preference, plan.slice) : preference;
  const { focus } = attributes;
  const selection = useMemo(
    () => (plan.kind === "drawn" ? focusSelection(plan.slice.fileDiff, span.side, focus) : null),
    [plan, span.side, focus],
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

  // A value-returning switch with no `default`: a fifth plan is a compile error here, not a
  // figure that silently draws nothing.
  const body = ((): ReactElement => {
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
  })();

  return (
    <figure className="overflow-hidden rounded-md border border-border bg-diff-surface">
      <FigureCaption title={attributes.title} places={[{ path, span }]} links={links} />
      {body}
    </figure>
  );
}
