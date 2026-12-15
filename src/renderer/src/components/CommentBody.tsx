import { type ReactElement } from "react";
import { Markdown } from "@/components/Markdown";
import { useReviewStore, selectActivePr } from "@/stores/review";

type CommentBodyProps = { body: string };

export function CommentBody({ body }: CommentBodyProps): ReactElement {
  const pr = useReviewStore(selectActivePr);
  return (
    <Markdown
      text={body}
      github={pr}
      className="space-y-2 text-base break-words text-foreground select-text"
    />
  );
}
