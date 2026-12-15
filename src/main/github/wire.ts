import * as z from "zod";
import { CommitSha } from "../../shared/git";
import { DISPLAY_NAME_MAX } from "../../shared/github-ipc";

export const PullRequestReviewState = z.enum([
  "APPROVED",
  "CHANGES_REQUESTED",
  "COMMENTED",
  "DISMISSED",
  "PENDING",
]);
export type PullRequestReviewState = z.infer<typeof PullRequestReviewState>;

export type SubmittedReviewState = "approved" | "changesRequested" | "commented" | "dismissed";

export function submittedState(state: PullRequestReviewState): SubmittedReviewState | null {
  switch (state) {
    case "APPROVED":
      return "approved";
    case "CHANGES_REQUESTED":
      return "changesRequested";
    case "COMMENTED":
      return "commented";
    case "DISMISSED":
      return "dismissed";
    case "PENDING":
      return null;
  }
}

export const RawActor = z
  .object({ kind: z.string().max(64), login: z.string(), avatarUrl: z.unknown().optional() })
  .nullable();
export type RawActor = z.infer<typeof RawActor>;

export const RawStackEntry = z.object({ position: z.int() });

export function displayName(text: string | null | undefined): string | null {
  return text === null || text === undefined || text === "" || text.length > DISPLAY_NAME_MAX
    ? null
    : text;
}

export function isoTime(text: unknown): string | null {
  const parsed = z.iso.datetime({ offset: true }).safeParse(text);
  return parsed.success ? parsed.data : null;
}

export function commitOf(raw: { oid: string } | null | undefined): CommitSha | null {
  const commit = CommitSha.safeParse(raw?.oid);
  return commit.success ? commit.data : null;
}
