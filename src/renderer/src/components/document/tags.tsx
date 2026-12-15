import { useMemo, type ReactElement, type ReactNode } from "react";
import type { TagAttributes, TagName, TagPlacement } from "../../../../shared/document-components";
import { readTagMark, tagFallback, type TagFallback } from "@/lib/document-tags";
import { PILL } from "@/components/ui/pill";
import { TooltipHint } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { Callout } from "./Callout";
import { ChapterLink } from "./ChapterLink";
import { CodeExcerpt } from "./CodeExcerpt";
import { Comparison } from "./Comparison";
import { DiffSlice } from "./DiffSlice";
import { FindingCard } from "./FindingCard";

export type TagProps<N extends TagName> = { attributes: TagAttributes<N>; children?: ReactNode };

const TAG_COMPONENTS: { [N in TagName]: (props: TagProps<N>) => ReactElement } = {
  Callout,
  Diff: DiffSlice,
  Code: CodeExcerpt,
  Compare: Comparison,
  Chapter: ChapterLink,
  Finding: FindingCard,
};

function DrawnTag<N extends TagName>({
  tag,
  children,
}: {
  tag: { name: N; attributes: TagAttributes<N> };
  children: ReactNode;
}): ReactElement {
  const Component: (props: TagProps<N>) => ReactElement = TAG_COMPONENTS[tag.name];
  return <Component attributes={tag.attributes}>{children}</Component>;
}

function fallbackText(fallback: TagFallback): string {
  switch (fallback) {
    case "newer":
      return "needs a newer Reviewer";
    case "undrawable":
      return "could not draw";
  }
}

function FallbackChip({ name, fallback }: { name: string | null; fallback: TagFallback }) {
  return (
    <TooltipHint content={name === null ? "<>" : `<${name}>`} side="top" align="center">
      <span className={cn(PILL, "mx-0.5 bg-border/40 align-baseline text-text-muted")}>
        {fallbackText(fallback)}
      </span>
    </TooltipHint>
  );
}

type DocumentTagElementProps = {
  mark: unknown;
  placement: TagPlacement;
  children?: ReactNode;
};

export function DocumentTagElement({
  mark,
  placement,
  children,
}: DocumentTagElementProps): ReactElement {
  const reading = useMemo(() => readTagMark(mark), [mark]);
  if (reading === null) {
    return placement === "block" ? <div>{children}</div> : <span>{children}</span>;
  }
  if (reading.ok) {
    return <DrawnTag tag={reading.tag}>{children}</DrawnTag>;
  }
  const chip = <FallbackChip name={reading.name} fallback={tagFallback(reading.issue)} />;
  return placement === "block" ? (
    <div className="space-y-2">
      <p>{chip}</p>
      {children}
    </div>
  ) : (
    <span>
      {children}
      {chip}
    </span>
  );
}
