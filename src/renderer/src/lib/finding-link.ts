import { findingMatches, type TagLocation } from "../../../shared/document-components";
import type { Comment } from "../../../shared/review";

// Where a `<Finding at='path:12-14' />` goes, and what its card says: the one comment whose
// anchor is exactly the place, by the catalog's own `findingMatches` — the rule `rvw` refused
// anything but exactly one match by. The claim the card shows is `shared/markdown.ts`'s
// `findingClaim`, the reading `rvw show` lists a finding by.
//
// The rule runs here over the session's *live* comments, which are not the artifact's: the
// reader adds comments in the app (stamped exactly like imported ones, with no origin) and
// deletes them. That is why the rule is exact and has no overlap fallback (`findingMatches`
// says it in full): an exact anchor can lose its comment or gain a twin, and either leaves the
// place naming no one comment; it can never come to name a comment the author did not mean.
//
// A place that names no comment, or two, is not guessed at: the gate refused it, so it reaches
// the app only from an artifact nobody gated, or after the reader deleted the comment or wrote
// one on the very same lines, and a card for whichever comment came first would be a card for a
// finding the author did not name. The figure says so instead
// (`components/document/FindingCard.tsx`).

/** What a surface that navigates hands its findings' cards: the session's comments, and the
 * store's own way to a comment (`focusComment`, the rail row's), which leaves the document
 * through `leaveDoc` and so starts a trip back to it exactly as the rail's row does. */
export type FindingLinks = {
  comments: readonly Comment[];
  onOpen: (commentId: string) => void;
};

/** The comment a place names — or null when it names no one comment. */
export function findingTarget(comments: readonly Comment[], location: TagLocation): Comment | null {
  const matches = findingMatches(comments, location);
  const [comment] = matches;
  return matches.length === 1 && comment !== undefined ? comment : null;
}
