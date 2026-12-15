import type { RecentReview } from "../../../shared/review-ipc";
import { clamp } from "../../../shared/clamp";
import { baseName } from "../../../shared/path-name";
import { pullRequestLabel, type PullRequest } from "../../../shared/pull-request";
import { reviewKindOf, reviewSuffix } from "../../../shared/review-kind";
import { reviewsOf } from "../../../shared/review-queue";
import { shortRef } from "./refs";

export function recentFileName(path: string): string {
  const name = baseName(path);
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
