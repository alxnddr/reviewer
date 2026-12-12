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

// Where a component tag in the document tier is drawn. `Markdown` hands every marked element
// here (`lib/document-tags.ts` says how a tag is marked); this module reads the mark through
// the catalog and draws it with the tag's component, or — when the catalog will not have it —
// draws what the author wrote inside it and a quiet chip saying why the rest is missing.
//
// The renderer never throws on a tag and never drops one silently. The artifact is untrusted
// whether or not `rvw` gated it: it may have been written for a newer Reviewer whose catalog
// has tags this one lacks, or edited by hand. So a tag this build cannot draw still shows its
// children — the words are the author's and are worth reading — and the chip says which of
// the two it is: "needs a newer Reviewer" for a PascalCase name the catalog does not know,
// "could not draw" for anything the gate would have refused.

/** What a tag's component is handed: its attributes, already read by its catalog schema — a
 * tone, not the string `"risk"` — and its children, the markdown it held, already rendered. */
export type TagProps<N extends TagName> = { attributes: TagAttributes<N>; children?: ReactNode };

/** One component per catalog tag, and a `Record` over the catalog's names, so a tag added to
 * `DOCUMENT_TAGS` is a compile error here until it has a component — the catalog and the
 * renderer cannot drift into a tag the gate passes and the app cannot draw. */
const TAG_COMPONENTS: { [N in TagName]: (props: TagProps<N>) => ReactElement } = {
  Callout,
  Diff: DiffSlice,
  Code: CodeExcerpt,
  Compare: Comparison,
  Chapter: ChapterLink,
  Finding: FindingCard,
};

/** A catalog tag with its component — generic over the name so the record lookup and the
 * attributes it is handed are the same row (a `DocumentTag` is one of these for its name). */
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

/** The muted chip a tag this build cannot draw wears, with the tag as written in its hint. */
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
  /** The mark the element carries (`TAG_MARK`), or whatever an element that is not a tag has
   * there — read, never trusted. */
  mark: unknown;
  /** Which element the tag was marked as — a block's `div` or an inline `span`. */
  placement: TagPlacement;
  children?: ReactNode;
};

/** A marked element: the tag's component, or its children and a chip, or — for an element
 * that carries no mark at all — just the element. */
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
