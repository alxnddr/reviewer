import { TagLocation } from "../src/shared/document-components";
import { placeSpelling } from "../src/shared/markdown";
import type { AnchorSpan } from "../src/shared/review";
import { classifyPath, REVIEW_MD } from "../src/shared/review-files/names";
import { encodeText } from "../src/shared/review-files/text";
import { textOf } from "./add-write";
import type { OpenedDraft } from "./draft";
import { writeDraftFile } from "./draft-write";
import type { CliError } from "./errors";

type CardsRewritten =
  | { readonly ok: true; readonly value: readonly string[] }
  | { readonly ok: false; readonly error: CliError };

const FINDING_AT = /(<Finding\b[^>]*?\bat=)(['"])([^'"]*)\2/gu;

type TagRewrite = { readonly text: string; readonly count: number };

function rewriteFindingTags(text: string, from: AnchorSpan, to: string): TagRewrite {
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

export const NO_CARDS: CardsRewritten = { ok: true, value: [] };

export function rewriteCards(draft: OpenedDraft, from: AnchorSpan, to: string): CardsRewritten {
  if (placeSpelling(from) === to) {
    return NO_CARDS;
  }
  const changed: string[] = [];
  for (const [path, bytes] of draft.files) {
    if (path !== REVIEW_MD && classifyPath(path).kind !== "layer") {
      continue;
    }
    const rewrite = rewriteFindingTags(textOf(bytes), from, to);
    if (rewrite.count === 0) {
      continue;
    }
    const written = writeDraftFile(draft.root, path, encodeText(rewrite.text), true);
    if (!written.ok) {
      return written;
    }
    changed.push(path);
  }
  return { ok: true, value: changed };
}
