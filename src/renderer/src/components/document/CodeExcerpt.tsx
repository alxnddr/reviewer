import { useContext, type ReactElement } from "react";
import { DocumentFiguresContext } from "./context";
import { FigureCaption } from "./FigureCaption";
import { HeadLines } from "./HeadLines";
import type { TagProps } from "./tags";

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
