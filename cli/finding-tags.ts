import { TagLocation } from "../src/shared/document-components";
import type { AnchorSpan } from "../src/shared/review";

// `<Finding at='…'>` cards that name a finding by its place, rewritten when `rvw add finding
// --replace` moves the finding. A card resolves only to a comment whose anchor is exactly its
// place (`findingMatches`), so a moved finding leaves every card that named it unresolved, which
// `check` refuses with the new place to paste. Rewriting them in the same call saves that round
// trip, and is safe for the same reason the exact match is: a card is rewritten only when its
// place reads (through the catalog's own `TagLocation`) as exactly the old anchor, so a card naming
// another comment on overlapping lines is left alone.
//
// Pure over text: the caller reads review.md and the layer files and writes back what changed.
// The tag is found by its attribute's text rather than by parsing the document, because the
// rewrite must leave every other byte of the file as the author wrote it.

/** `<Finding` and then, before the tag closes, `at=` and a quoted value. */
const FINDING_AT = /(<Finding\b[^>]*?\bat=)(['"])([^'"]*)\2/gu;

export type TagRewrite = { readonly text: string; readonly count: number };

/** `text` with every `<Finding>` whose place is exactly `from` given `to` instead, and how many. */
export function rewriteFindingTags(text: string, from: AnchorSpan, to: string): TagRewrite {
  let count = 0;
  const rewritten = text.replaceAll(
    FINDING_AT,
    (whole, opening: string, quote: string, value: string) => {
      const location = TagLocation.safeParse(value);
      if (!location.success || !samePlace(location.data, from)) {
        return whole;
      }
      count += 1;
      return `${opening}${quote}${to}${quote}`;
    },
  );
  return { text: rewritten, count };
}

function samePlace(location: TagLocation, anchor: AnchorSpan): boolean {
  return (
    location.path === anchor.file &&
    location.span.side === anchor.side &&
    location.span.startLine === anchor.startLine &&
    location.span.endLine === anchor.endLine
  );
}
