import type { RecentReview } from "../../../shared/review-ipc";
import { clamp } from "../../../shared/clamp";
import { pullRequestLabel, type PullRequest } from "../../../shared/pull-request";
import { reviewKindOf, reviewSuffix } from "../../../shared/review-kind";
import { reviewsOf } from "../../../shared/review-queue";
import { pullRequestName } from "./pull-request-names";
import { shortRef } from "./refs";

export function recentFileName(path: string): string {
  const name = path.split("/").pop() ?? path;
  const kind = reviewKindOf(name);
  return kind === null ? name : name.slice(0, -reviewSuffix(kind).length);
}

export function recentRange(summary: NonNullable<RecentReview["summary"]>): string {
  return `${shortRef(summary.base)} → ${shortRef(summary.head)}`;
}

export function recentTitle(review: RecentReview): string {
  if (review.summary === null) {
    return recentFileName(review.path);
  }
  return review.summary.title ?? recentRange(review.summary);
}

export function recentSubject(summary: NonNullable<RecentReview["summary"]>): string {
  return summary.pr === null ? summary.repoName : pullRequestName(summary.pr);
}

export function showsRange(review: RecentReview): boolean {
  return review.summary !== null && review.summary.title !== null && review.summary.pr === null;
}

export function recentSearchText(review: RecentReview): string {
  const name = recentFileName(review.path);
  const summary = review.summary;
  if (summary === null) {
    return name;
  }
  const pr = summary.pr === null ? "" : pullRequestLabel(summary.pr);
  return [summary.repoName, summary.base, summary.head, summary.title ?? "", pr, name].join(" ");
}

export function filterRecents(
  reviews: readonly RecentReview[],
  query: string,
): readonly RecentReview[] {
  const words = query
    .toLowerCase()
    .split(/\s+/u)
    .filter((word) => word.length > 0);
  if (words.length === 0) {
    return reviews;
  }
  return reviews.filter((review) => {
    const haystack = recentSearchText(review).toLowerCase();
    return words.every((word) => haystack.includes(word));
  });
}

export type RecentGroup = { label: string; reviews: RecentReview[] };

const AGE_BANDS: readonly { label: string; days: number }[] = [
  { label: "Today", days: 0 },
  { label: "Yesterday", days: 1 },
  { label: "Previous 7 days", days: 7 },
  { label: "Previous 30 days", days: 30 },
];

const OLDER = "Older";

const DAY_MS = 24 * 3600 * 1000;

function startOfDay(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

export function groupRecents(reviews: readonly RecentReview[], now: Date): RecentGroup[] {
  const today = startOfDay(now);
  const groups = new Map<string, RecentReview[]>();
  for (const review of reviews) {
    const modified = new Date(review.modified).getTime();
    const band = Number.isNaN(modified)
      ? undefined
      : AGE_BANDS.find(({ days }) => modified >= today - days * DAY_MS);
    const label = band?.label ?? OLDER;
    groups.set(label, [...(groups.get(label) ?? []), review]);
  }
  return [...AGE_BANDS.map(({ label }) => label), OLDER]
    .map((label) => ({ label, reviews: groups.get(label) ?? [] }))
    .filter((group) => group.reviews.length > 0);
}

export function stepIndex(current: number, delta: number, count: number): number {
  if (count === 0) {
    return -1;
  }
  return clamp(current + delta, 0, count - 1);
}

export function reviewedHere(
  reviews: readonly RecentReview[],
  pr: PullRequest,
): RecentReview | null {
  return reviewsOf(reviews, pr)[0] ?? null;
}
