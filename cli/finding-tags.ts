import { TagLocation } from "../src/shared/document-components";
import type { AnchorSpan } from "../src/shared/review";

const FINDING_AT = /(<Finding\b[^>]*?\bat=)(['"])([^'"]*)\2/gu;

export type TagRewrite = { readonly text: string; readonly count: number };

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
