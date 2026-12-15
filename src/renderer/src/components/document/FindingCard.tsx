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

const CARD = "flex w-full flex-col gap-1 rounded-lg bg-muted px-3.5 py-2.5 text-left text-sm";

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
