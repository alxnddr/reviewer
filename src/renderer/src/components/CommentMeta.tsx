import { type ReactElement } from "react";
import { type Comment, type CommentSeverity, reservedTag } from "../../../shared/review";
import { cn } from "@/lib/utils";
import { groupTitle } from "@/lib/summary";

// The authored vocabulary a comment can carry, drawn once for every surface that shows a
// comment: the card in the diff and the row in the rail. One module rather than a pill per
// surface, because the two are read against each other — a reader scans the rail for the
// blocking findings and then looks at the card for one of them, and a tone that meant
// "blocking" in the column has to mean it on the card.
//
// Two fields, two different kinds of thing, and the split is the whole point:
//
// - `severity` is a closed enum (`shared/review.ts`), so the app may colour it. Three
//   levels, three tones already in the ramp — `--destructive` is what the app uses for the
//   irreversible, `--warning` for drift, and muted ink for everything it will not raise its
//   voice about. No new token: `design/README.md` is emphatic that the palette is
//   hand-maintained, and three findings' worth of chrome does not earn a fourth hue.
// - `tag` is free text, so it gets exactly one style whatever it says. Colouring a label by
//   what it appears to mean would be the app claiming to understand a vocabulary it has
//   never seen; the README's promise is that `rvw` has no opinion about what a bug is.
//
// The one exception is the three reserved words (`reservedTag`), and it is a stance, not a
// weight: `pre-existing`, `decision` and `question` say where a comment came from rather
// than how much it matters, so they are drawn *quieter* than a label the author invented.
// That is the entire extent of the app's opinion, and it lives in one `reservedTag` call.

/** Severity → its ink, the Summary's rule: only the one that blocks takes a colour. A `switch`
 * with no `default`, so a fourth level is a compile error here (the closed-union rule). */
function severityInk(severity: CommentSeverity): string {
  switch (severity) {
    case "blocking":
      return "font-medium text-destructive";
    case "important":
      return "font-medium text-foreground";
    case "minor":
      return "text-text-muted";
  }
}

/** The severity as a word, in the Summary's own heading for it ("Blocking"). */
export function SeverityWord({ severity }: { severity: CommentSeverity }): ReactElement {
  return (
    <span className={cn("shrink-0 text-xs", severityInk(severity))}>{groupTitle(severity)}</span>
  );
}

/** A tag, as the author wrote it, in plain ink: a reserved word one step quieter, because stance
 * is the quietest thing a comment can say. */
export function TagWord({ tag }: { tag: string }): ReactElement {
  return (
    <span
      className={cn(
        "max-w-32 truncate text-xs",
        reservedTag(tag) === null ? "text-text-muted" : "text-text-faint",
      )}
    >
      {tag}
    </span>
  );
}

/** Both words, in the fixed order severity-then-tag: the axis before the label, the same
 * order both exports write them in. Null when the comment carries neither — a review that
 * uses no vocabulary renders exactly as it did before this existed, with no empty pill and
 * no reserved space. */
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
    <span className={cn("flex min-w-0 shrink-0 items-center gap-2", className)}>
      {comment.severity !== undefined && <SeverityWord severity={comment.severity} />}
      {comment.tag !== undefined && <TagWord tag={comment.tag} />}
    </span>
  );
}

/** The same two values as a sentence, for a place with no room to draw them — the rail
 * row's hover hint, which already carries the body in full. Null on a comment with
 * neither, so the hint gains no empty line. */
export function commentMetaLabel(comment: Pick<Comment, "severity" | "tag">): string | null {
  const parts = [comment.severity, comment.tag].filter((part) => part !== undefined);
  return parts.length === 0 ? null : parts.join(" · ");
}
