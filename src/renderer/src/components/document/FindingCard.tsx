import { useContext, useMemo, type ReactElement, type ReactNode } from "react";
import { MessageSquare } from "lucide-react";
import { CommentMeta } from "@/components/CommentMeta";
import { TooltipHint } from "@/components/ui/tooltip";
import { lineMarker } from "@/lib/document-figures";
import { findingTarget } from "@/lib/finding-link";
import { findingClaim } from "../../../../shared/markdown";
import { cn } from "@/lib/utils";
import { DocumentFiguresContext, InLink } from "./context";
import type { TagProps } from "./tags";

// `<Finding at='src/client.ts:40-52' />` — one of the review's comments, set into the prose as a
// compact card, where the prose says why it matters. The author names the comment by its place
// (the one identity a comment has on the wire — it carries no id until the app stamps one) and
// the app draws the rest from the comment itself: its severity and tag in the pills the rail and
// the card in the diff wear (`CommentMeta`), and the claim its body opens with
// (`shared/markdown.ts`'s `findingClaim`). Nothing is copied into the prose, so a body the
// reader edits in the app is the body the card shows.
//
// Following it is the rail row's own verb (`FindingLinks.onOpen`, `focusComment`): it focuses the
// comment in the diff, clearing a solo that would hide it, and leaves the document as one step in
// history — so Back returns to the card exactly as it does from a reference chip, and nothing
// here moves the reader by hand (`navigation.test.ts`).
//
// A place that names no one comment (an artifact nobody gated, a comment the reader has since
// deleted, or a second one the reader wrote on the very same lines) draws a quiet line naming
// the place, not a card for a guess. The match is exact, never overlap, so nothing the reader
// does in the app can move the card onto another comment (`lib/finding-link.ts`). Inside another link's
// words (`InLink`) — which a block tag can only reach in an artifact the gate refused — the card
// is drawn without its button, for the reason `ChapterLink` draws its words alone there.
//
// No state and no store, like every figure (`figures.test.ts`): the comments arrive through the
// surface's context, and the card is its final height in the render that mounts it — nothing is
// read asynchronously — so the overview's scroll return is unaffected.

/** The card's face: the pills and the place on one line, the claim under it. */
function CardFace({
  meta,
  place,
  claim,
}: {
  meta: ReactNode;
  place: string;
  claim: ReactNode;
}): ReactElement {
  return (
    <>
      <span className="flex min-w-0 items-center gap-2">
        <MessageSquare aria-hidden="true" className="size-3.5 shrink-0 text-text-faint" />
        {meta}
        <span className="ml-auto min-w-0 truncate font-mono text-xs text-text-faint">{place}</span>
      </span>
      <span className="line-clamp-2 font-semibold break-words text-foreground">{claim}</span>
    </>
  );
}

const CARD =
  "flex w-full flex-col gap-1 rounded-md border border-border bg-border/20 px-3 py-2 text-left text-sm";

export function FindingCard({ attributes }: TagProps<"Finding">): ReactElement {
  const { findings } = useContext(DocumentFiguresContext);
  const inLink = useContext(InLink);
  const { path, span } = attributes.at;
  const place = `${path}${lineMarker(span)}`;
  const target = useMemo(
    () => (findings === undefined ? null : findingTarget(findings.comments, attributes.at)),
    [findings, attributes.at],
  );
  const claim = useMemo(() => (target === null ? [] : findingClaim(target.body)), [target]);

  if (findings === undefined || target === null) {
    return (
      <p className="rounded-md border border-dashed border-border px-3 py-2 text-xs text-text-muted">
        {findings === undefined
          ? `A finding at ${place}.`
          : `No one comment of this review is anchored at ${place}.`}
      </p>
    );
  }

  const face = (
    <CardFace
      meta={<CommentMeta comment={target} />}
      place={place}
      claim={claim.map((run, index) =>
        run.code ? (
          <code key={index} className="font-mono text-[0.92em] font-normal">
            {run.text}
          </code>
        ) : (
          <span key={index}>{run.text}</span>
        ),
      )}
    />
  );
  if (inLink) {
    return <span className={CARD}>{face}</span>;
  }
  return (
    <TooltipHint content="Open this comment in the diff" side="top" align="center">
      <button
        type="button"
        onClick={() => findings.onOpen(target.id)}
        className={cn(
          CARD,
          "cursor-pointer transition-colors hover:bg-border/40 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none",
        )}
      >
        {face}
      </button>
    </TooltipHint>
  );
}
