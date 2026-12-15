import { type ReactElement } from "react";
import { type Comment, type CommentSeverity, reservedTag } from "../../../shared/review";
import { SeverityGlyph } from "@/components/StatusGlyph";
import { cn } from "@/lib/utils";
import { groupTitle } from "@/lib/summary";

function SeverityWord({ severity }: { severity: CommentSeverity }): ReactElement {
  return (
    <span className="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
      <SeverityGlyph severity={severity} />
      {groupTitle(severity)}
    </span>
  );
}

export function TagWord({ tag }: { tag: string }): ReactElement {
  return (
    <span
      className={cn(
        "max-w-32 truncate text-xs",
        reservedTag(tag) === null ? "text-muted-foreground" : "text-text-faint",
      )}
    >
      {tag}
    </span>
  );
}

export function CommentMeta({
  comment,
  className,
}: {
  comment: Pick<Comment, "severity" | "tag">;
  className?: string;
}): ReactElement | null {
  if (comment.severity === undefined && comment.tag === undefined) {
    return null;
  }
  return (
    <span className={cn("flex min-w-0 shrink-0 items-center gap-x-3", className)}>
      {comment.severity !== undefined && <SeverityWord severity={comment.severity} />}
      {comment.tag !== undefined && <TagWord tag={comment.tag} />}
    </span>
  );
}

export function commentMetaLabel(comment: Pick<Comment, "severity" | "tag">): string | null {
  const parts = [comment.severity, comment.tag].filter((part) => part !== undefined);
  return parts.length === 0 ? null : parts.join(", ");
}
