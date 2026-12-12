import { Children, useContext, useMemo, type ReactElement } from "react";
import { Button } from "@/components/ui/button";
import { TooltipHint } from "@/components/ui/tooltip";
import { chapterTarget } from "@/lib/chapter-link";
import { DocumentFiguresContext, InLink } from "./context";
import type { TagProps } from "./tags";

// `<Chapter label='Backoff'>the retry policy</Chapter>` — a sentence handing the reader on to
// another chapter of the review, as a link. The author names the chapter by its label (the one
// identity a layer has on the wire) and, optionally, the words to link; the app draws the rest:
// the chapter's section number, set as the rail sets it, and the chip a file reference wears, so
// the two kinds of "go there" in a sentence look like the same kind of thing.
//
// Following it is the store's own layer navigation (`ChapterLinks.onOpen`, `setActiveLayer`):
// it solos the chapter and leaves the document through `leaveDoc`, so from the overview it
// starts a trip back exactly as a section heading's click does, and `doc-trip.test.ts` has
// nothing new to hold — no `overviewOpen` is written here or anywhere near it.
//
// A label that names no one layer (an artifact nobody gated), or a surface that does not
// navigate, draws the words alone, with the label in the hint: the author's sentence still reads.
// So does one inside another link's words (`InLink` in `./context` says why), and the link's own
// words are drawn under `InLink`, so a reference or a chapter in them is words too.

export function ChapterLink({ attributes, children }: TagProps<"Chapter">): ReactElement {
  const { chapters } = useContext(DocumentFiguresContext);
  const inLink = useContext(InLink);
  const { label } = attributes;
  const target = useMemo(
    () => (chapters === undefined ? null : chapterTarget(chapters.layers, label)),
    [chapters, label],
  );
  const words = Children.count(children) > 0 ? children : label;

  // Inside another link's words (an artifact nobody gated: the gate refuses it as
  // `linkInLink`), the words alone — a button here would sit inside that link's button.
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
      {/* The file chip's own shape (`Markdown`'s `FileChip` says why inline-block and no fixed
          height): a link that sits in the line rather than swelling it. */}
      <Button
        type="button"
        variant="chrome"
        size="xs"
        onClick={() => chapters.onOpen(layer.id)}
        className="mx-0.5 inline-block h-auto rounded border border-border-strong px-1.5 align-baseline text-sm leading-5"
      >
        <span className="mr-1 font-mono text-xs text-text-faint">{ordinal}</span>
        <InLink value={true}>{words}</InLink>
      </Button>
    </TooltipHint>
  );
}
