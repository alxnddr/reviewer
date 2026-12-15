import * as z from "zod";
import { BranchName, CommitSelection, RepoInfo } from "./git";
import { Comment, ReviewDiff, ReviewLayer, ReviewOrigin, ReviewOverview } from "./review";
import { ReadProgress } from "./review-progress";

export const SessionId = z.uuid();
export type SessionId = z.infer<typeof SessionId>;

export const SessionSource = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("local"), repo: RepoInfo }),
]);
export type SessionSource = z.infer<typeof SessionSource>;

export const Session = z.object({
  id: SessionId,
  source: SessionSource,
  head: BranchName.nullable(),
  base: BranchName.nullable().default(null),
  commitSelection: CommitSelection.nullable(),
  selectedFilePath: z.string().min(1).nullable(),
  scrollTop: z.number().finite().nonnegative(),
  comments: z.array(Comment),
  layers: z.array(ReviewLayer),
  overview: ReviewOverview.nullable().default(null),
  reviewDiff: ReviewDiff.nullable().default(null),
  reviewSubrange: CommitSelection.nullable().default(null),
  reviewOrigin: ReviewOrigin.nullable().default(null),
  reviewPath: z.string().min(1).nullable().default(null),
  ...ReadProgress.shape,
});
export type Session = z.infer<typeof Session>;

export function repinSession(
  session: Session,
  pin: { repo: RepoInfo; reviewDiff: ReviewDiff },
): Session {
  const sameKind = session.reviewDiff?.kind === pin.reviewDiff.kind;
  if (sameKind && session.source.repo.path === pin.repo.path) {
    return session;
  }
  return {
    ...session,
    source: { kind: "local", repo: pin.repo },
    reviewDiff: pin.reviewDiff,
    reviewSubrange: sameKind ? session.reviewSubrange : null,
  };
}

// A debounced write-back can land after main re-pinned the review; main's pin wins.
export function withStoredPin(incoming: Session, stored: Session | undefined): Session {
  if (stored === undefined || stored.reviewOrigin === null) {
    return incoming;
  }
  return {
    ...incoming,
    source: stored.source,
    reviewDiff: stored.reviewDiff,
    reviewSubrange: stored.reviewDiff?.kind === "frozenPatch" ? null : incoming.reviewSubrange,
  };
}

export const SessionSnapshot = z.object({
  sessions: z.array(Session),
  activeSessionId: SessionId.nullable(),
});
export type SessionSnapshot = z.infer<typeof SessionSnapshot>;

export const SessionStoreFile = z.object({
  version: z.literal(2),
  sessions: z.array(Session),
  activeSessionId: SessionId.nullable(),
});
export type SessionStoreFile = z.infer<typeof SessionStoreFile>;

export const SessionCreateRequest = z.object({ source: SessionSource });
export type SessionCreateRequest = z.infer<typeof SessionCreateRequest>;

export const SessionIdRequest = z.object({ id: SessionId });
export type SessionIdRequest = z.infer<typeof SessionIdRequest>;

export const SessionOrderRequest = z.object({ ids: z.array(SessionId) });
export type SessionOrderRequest = z.infer<typeof SessionOrderRequest>;
