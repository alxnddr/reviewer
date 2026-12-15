import { basename, join } from "node:path";
import { reviewSuffix, type ReviewKind } from "../review-kind";

export const REVIEW_REPO_SWITCH = "--repo";

export const REVIEW_BEHIND_SWITCH = "--behind";

export function reviewsDir(
  env: Readonly<Record<string, string | undefined>>,
  home: string,
): string {
  const override = env.RVW_HOME;
  return override !== undefined && override.length > 0
    ? join(override, "reviews")
    : join(home || "/", ".rvw", "reviews");
}

export function reviewFileName(
  repoPath: string,
  base: string,
  head: string,
  stamp: number,
  kind: ReviewKind,
): string {
  const repo = slug(basename(repoPath)) || "review";
  return `${repo}-${slug(base)}-${slug(head)}-${stamp}${reviewSuffix(kind)}`;
}

function slug(value: string): string {
  return value
    .replaceAll(/[^a-zA-Z0-9]+/gu, "-")
    .replaceAll(/^-+|-+$/gu, "")
    .slice(0, 16);
}
