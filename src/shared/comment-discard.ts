import type { Comment } from "./review";
import { DISCARD_NOTE_MAX, type DiscardRecord } from "./review-progress";
import { commentFingerprint } from "./fingerprint";

export type CommentDiscard = { note: string | null };

export type CommentDiscards = ReadonlyMap<string, CommentDiscard>;

export const NO_DISCARDS: CommentDiscards = new Map();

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

export function discardsOf(records: Readonly<Record<string, DiscardRecord>>): CommentDiscards {
  return new Map(
    Object.entries(records).map(([key, record]) => [key, { note: record.note ?? null }]),
  );
}

export function discardRecords(discards: CommentDiscards): Record<string, DiscardRecord> {
  return Object.fromEntries(
    [...discards].map(([key, discard]) => [
      key,
      discard.note === null ? {} : { note: discard.note },
    ]),
  );
}
