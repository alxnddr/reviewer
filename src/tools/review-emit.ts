import { ANALYSIS_CACHE_KEY, parsePatch } from "../shared/diff/patch";
import { countLabel } from "../shared/plural";
import { hasPostable } from "../shared/postable-comment";
import type { PullRequest } from "../shared/pull-request";
import type { ReviewArtifact } from "../shared/review";
import { parseReviewArtifact, validatePlacement } from "./review-validator";
import { reviewWarnings } from "./review-warnings";
import type { ValidationDeps, ValidationProblem, ValidationWarning } from "./review-problems";
import { expandWholeFileRanges } from "./whole-file-ranges";

type EmitInput = {
  repo: string;
  base: string;
  head: string;
  reviewedHead?: string;
  pr?: PullRequest;
  patch: string;
  embedPatch?: boolean;
  comments: unknown;
  layers: unknown;
  overview?: unknown;
  deps?: ValidationDeps;
};

type EmitResult =
  | { ok: true; artifact: ReviewArtifact; warnings: ValidationWarning[] }
  | { ok: false; problems: ValidationProblem[] };

export function emitReviewArtifact(input: EmitInput): EmitResult {
  const expansion = expandWholeFileRanges(
    input.layers,
    parsePatch(input.patch, ANALYSIS_CACHE_KEY),
  );

  const candidate = withoutUndefined({
    repo: input.repo,
    base: input.base,
    head: input.head,
    reviewedHead: input.reviewedHead,
    pr: input.pr,
    patch: input.embedPatch === true && input.patch.length > 0 ? input.patch : undefined,
    overview: input.overview,
    comments: input.comments,
    layers: expansion.layers,
  });

  const parsed = parseReviewArtifact(candidate);
  if (!parsed.ok) {
    return { ok: false, problems: [...expansion.problems, ...expansion.restore(parsed.problems)] };
  }
  const deps = input.deps ?? {};
  const problems = [
    ...expansion.problems,
    ...expansion.restore(validatePlacement(parsed.artifact, input.patch, deps)),
  ];
  return problems.length === 0
    ? { ok: true, artifact: parsed.artifact, warnings: reviewWarnings(parsed.artifact, deps) }
    : { ok: false, problems };
}

function withoutUndefined(fields: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined));
}

export function postableGap(artifact: ReviewArtifact): { missing: number; total: number } {
  const missing = artifact.comments.filter((comment) => !hasPostable(comment)).length;
  return { missing, total: artifact.comments.length };
}

export function postableGapLine(gap: { missing: number; total: number }): string {
  return `${gap.missing} of ${countLabel(gap.total, "comment")} ${gap.missing === 1 ? "has" : "have"} no postable text`;
}

export function unlinkedPostableLine(gap: { missing: number; total: number }): string | null {
  const written = gap.total - gap.missing;
  if (written === 0) {
    return null;
  }
  return `${written} of ${countLabel(gap.total, "comment")} ${written === 1 ? "has" : "have"} postable text, which is for copying or for posting to a pull request — if this review is of a pull request, pass --pr so the app can link and post it; otherwise it is fine to keep`;
}
