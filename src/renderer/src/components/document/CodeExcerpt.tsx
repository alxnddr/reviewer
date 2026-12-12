import { useContext, type ReactElement } from "react";
import { DocumentFiguresContext } from "./context";
import { FigureCaption } from "./FigureCaption";
import { HeadLines } from "./HeadLines";
import type { TagProps } from "./tags";

// `<Code at='path:20-34' title='…' />` — lines the change did not make, set into the document:
// the function a change calls, the type it fills in, read at the review's head
// (`shared/head-file.ts` says why the head) and drawn by the same surface a `<Diff>` slice is,
// as context (`HeadLines`). The `<Diff>`'s counterpart: that one shows what changed, this one
// what the change leans on — so a figure of an unchanged file draws with no `+` or `-` at all,
// and a reader can tell the two apart at a glance by that alone.
//
// The caption is a `<Diff>`'s, and so is its door: on a surface that navigates to a file in the
// diff it opens the diff there; for a file outside the diff it is a label, since the excerpt is
// already the reader. A frozen review has no repository to read, and says so in one quiet line.
//
// No state, like every figure: the read lives in the window's memory of head files, and the
// height is reserved from the range before the read lands (`HeadLines`).

export function CodeExcerpt({ attributes }: TagProps<"Code">): ReactElement {
  const { links } = useContext(DocumentFiguresContext);
  const { path, span } = attributes.at;
  return (
    <figure className="overflow-hidden rounded-md border border-border bg-diff-surface">
      <FigureCaption title={attributes.title} places={[{ path, span }]} links={links} />
      <HeadLines path={path} span={span} focus={attributes.focus} />
    </figure>
  );
}
