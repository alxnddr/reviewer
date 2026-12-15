import { basename, join } from "node:path";
import { reviewSuffix, type ReviewKind } from "../review-kind";

// One --repo=<path> token: Chromium may reorder argv, splitting a two-token pair.
export const REVIEW_REPO_SWITCH = "--repo";

export const REVIEW_BEHIND_SWITCH = "--behind";

export function reviewsDir(
  env: Readonly<Record<string, string | undefined>>,
  home: string,
): string {
  const override = env.RVW_HOME;
  if (override !== undefined && override.length > 0) {
    return join(override, "reviews");
  }
  // An empty HOME would make the path relative to whatever cwd each program starts in.
  return join(home || "/", ".rvw", "reviews");
}

type ReviewedRange = { repoPath: string; base: string; head: string };

export function reviewFileName(
  { repoPath, base, head }: ReviewedRange,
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
