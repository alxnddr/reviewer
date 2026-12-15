import type { Comment } from "./review";
import { DISCARD_NOTE_MAX, type DiscardRecord } from "./review-progress";
import { commentFingerprint } from "./fingerprint";

// The findings the reader discarded, as the app works with them.
//
// Shared rather than renderer-side, unlike its sibling `lib/read-progress.ts`, because
// `diff/comment-annotations.ts` folds a comment's discard into the item `version` CodeView
// reconciles on. `discardOf` is the single place a comment becomes a key, so the surface and
// the rail cannot key on two different things.
//
// A discard is made against the comment's *claim* (`commentFingerprint`), as a read mark is
// made against a file's content: edit the body and the discard is gone, because the thing
// discarded is no longer the thing on screen. Kept is the default and has no record. The
// discard is the reader's alone; nothing here is ever written by the app.

/** A discarded finding, with the reader's note for the agent when they left one. */
export type CommentDiscard = { note: string | null };

/** A comment's fingerprint → its discard. A `Map` because that is what the app reads it as;
 * the record it persists to is the transport (`discardRecords`). */
export type CommentDiscards = ReadonlyMap<string, CommentDiscard>;

/** The shared empty map: a stable reference, so a session where nothing is discarded hands
 * every selector and `useMemo` the same identity. */
export const NO_DISCARDS: CommentDiscards = new Map();

/** A discard carrying what the reader typed: trimmed, capped, and none when it is blank. */
export function discardWithNote(note: string | null): CommentDiscard {
  const trimmed = note?.trim().slice(0, DISCARD_NOTE_MAX) ?? "";
  return { note: trimmed === "" ? null : trimmed };
}

export function discardOf(discards: CommentDiscards, comment: Comment): CommentDiscard | null {
  return discards.get(commentFingerprint(comment)) ?? null;
}

export function isDiscarded(discards: CommentDiscards, comment: Comment): boolean {
  return discards.has(commentFingerprint(comment));
}

/** Discard, re-note or restore one comment, returning the SAME map when nothing changed so a
 * no-op gesture costs no re-render and no disk write downstream. */
export function withDiscard(
  discards: CommentDiscards,
  comment: Comment,
  discard: CommentDiscard | null,
): CommentDiscards {
  const key = commentFingerprint(comment);
  if (discard === null) {
    if (!discards.has(key)) {
      return discards;
    }
    const next = new Map(discards);
    next.delete(key);
    return next;
  }
  if (discards.get(key)?.note === discard.note) {
    return discards;
  }
  return new Map(discards).set(key, discard);
}

/** How much of a comment set is still kept. Derived from the discards rather than stored
 * beside them, so the rail's count and the marks can never disagree. */
export type DiscardTally = { open: number; total: number };

export function tallyDiscards(
  comments: readonly Comment[],
  discards: CommentDiscards,
): DiscardTally {
  let open = 0;
  for (const comment of comments) {
    if (!isDiscarded(discards, comment)) {
      open += 1;
    }
  }
  return { open, total: comments.length };
}

/** Only the discards some comment in `comments` still answers to, applied once at the
 * persistence seam: without it, editing a body back to what it said before would raise an
 * old discard the reader could not know was still there. Answers the SAME map when every key
 * is live, because the write-back fires on every scroll. */
export function pruneDiscards(
  discards: CommentDiscards,
  comments: readonly Comment[],
): CommentDiscards {
  if (discards.size === 0) {
    return discards;
  }
  const live = new Set(comments.map((comment) => commentFingerprint(comment)));
  const next = new Map<string, CommentDiscard>();
  for (const [key, discard] of discards) {
    if (live.has(key)) {
      next.set(key, discard);
    }
  }
  return next.size === discards.size ? discards : next;
}

/** The persisted record → the app's map. */
export function discardsOf(records: Readonly<Record<string, DiscardRecord>>): CommentDiscards {
  return new Map(
    Object.entries(records).map(([key, record]) => [key, { note: record.note ?? null }]),
  );
}

/** The app's map → the record it persists as. */
export function discardRecords(discards: CommentDiscards): Record<string, DiscardRecord> {
  return Object.fromEntries(
    [...discards].map(([key, discard]) => [
      key,
      discard.note === null ? {} : { note: discard.note },
    ]),
  );
}
