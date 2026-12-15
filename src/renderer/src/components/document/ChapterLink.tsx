import { Children, useContext, useMemo, type ReactElement } from "react";
import { Button } from "@/components/ui/button";
import { TooltipHint } from "@/components/ui/tooltip";
import { chapterTarget } from "@/lib/chapter-link";
import { DocumentFiguresContext, InLink } from "./context";
import type { TagProps } from "./tags";

export function ChapterLink({ attributes, children }: TagProps<"Chapter">): ReactElement {
  const { chapters } = useContext(DocumentFiguresContext);
  const inLink = useContext(InLink);
  const { label } = attributes;
  const target = useMemo(
    () => (chapters === undefined ? null : chapterTarget(chapters.layers, label)),
    [chapters, label],
  );
  const words = Children.count(children) > 0 ? children : label;

  if (inLink) {
    return <span>{words}</span>;
  }
  if (chapters === undefined || target === null) {
    return (
      <TooltipHint
        content={chapters === undefined ? label : `No chapter is labelled “${label}”`}
        side="top"
        align="center"
      >
        <span className="underline decoration-text-faint decoration-dotted underline-offset-2">
          {words}
        </span>
      </TooltipHint>
    );
  }

  const { layer, ordinal } = target;
  return (
    <TooltipHint content={`Open chapter ${ordinal}, ${layer.label}`} side="top" align="center">
      <Button
        type="button"
        variant="chrome"
        size="xs"
        onClick={() => chapters.onOpen(layer.id)}
        className="mx-0.5 inline-block h-auto rounded-[5px] bg-field px-1.5 align-baseline text-sm leading-5 text-foreground hover:bg-border"
      >
        <span className="mr-1 font-mono text-xs text-text-faint">{ordinal}</span>
        <InLink value={true}>{words}</InLink>
      </Button>
    </TooltipHint>
  );
}
