import { type ReactElement } from "react";
import { Markdown } from "@/components/Markdown";
import { selectActiveSlice, useReviewStore } from "@/stores/review";

type CommentBodyProps = { body: string };

export function CommentBody({ body }: CommentBodyProps): ReactElement {
  const pr = useReviewStore((state) => selectActiveSlice(state)?.reviewOrigin?.pr ?? null);
  return (
    <Markdown
      text={body}
      github={pr}
      className="space-y-2 text-base break-words text-foreground select-text"
    />
  );
}
