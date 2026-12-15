import type { ReviewArtifact } from "../src/shared/review";
import type { ValidationProblem, ValidationWarning } from "../src/tools/review-problems";
import { validatePlacement } from "../src/tools/review-validator";
import { reviewWarnings } from "../src/tools/review-warnings";
import { overviewWordsOf } from "../src/tools/review-words";
import { pinnedPatch } from "./draft-pins";
import type { CliError } from "./errors";
import { gateDraft, runGate } from "./gate";
import { artifactDiff } from "./git";
import { folderMapOf, locatedProblems, type FolderMap, type LocatedProblem } from "./located";
import { NO_OVERVIEW_PROBLEM } from "./overview-text";
import type { CliReview, DraftFolder, SealedReview } from "./review-source";
import { chaptersOf } from "./scaffold";

export type CheckFailure = {
  readonly problems: ValidationProblem[];
  readonly located: LocatedProblem[];
  readonly overviewWords: number | null;
};

export type Placed = {
  readonly patch: string;
  readonly warnings: ValidationWarning[];
  readonly map: FolderMap;
  readonly chapters: ReviewArtifact["layers"];
  readonly hasLayers: boolean;
};

export type Checked =
  | { readonly kind: "cannotRun"; readonly error: CliError }
  | ({ readonly kind: "problems" } & CheckFailure)
  | ({ readonly kind: "clean"; readonly overviewWords: number | null } & Placed)
  | ({ readonly kind: "noOverview" } & Placed);

export async function checkReview(env: NodeJS.ProcessEnv, review: CliReview): Promise<Checked> {
  return review.form === "draft" ? await checkDraft(env, review) : await checkSealed(env, review);
}

async function checkSealed(env: NodeJS.ProcessEnv, review: SealedReview): Promise<Checked> {
  const { artifact } = review;
  const overviewWords = overviewWordsOf({ overview: artifact.overview });
  const map = folderMapOf(review.locations, artifact);
  const capture = artifactDiff(env, artifact);
  if (!capture.ok) {
    return { kind: "cannotRun", error: { code: "gitFailed", message: capture.message } };
  }
  const gated = await runGate(
    env,
    {
      repo: artifact.repo,
      head: artifact.reviewedHead ?? artifact.head,
      diagramProse: [artifact.overview, artifact.layers],
    },
    (deps) => validatePlacement(artifact, capture.patch, deps),
  );
  if (!gated.ok) {
    return { kind: "cannotRun", error: gated.error };
  }
  const problems = gated.value;
  if (problems.length > 0) {
    return { kind: "problems", problems, located: locatedProblems(problems, map), overviewWords };
  }
  return {
    kind: "clean",
    patch: capture.patch,
    warnings: reviewWarnings(artifact, gated.deps),
    overviewWords,
    map,
    chapters: artifact.layers,
    hasLayers: artifact.layers.length > 0,
  };
}

async function checkDraft(env: NodeJS.ProcessEnv, draft: DraftFolder): Promise<Checked> {
  const { reviewJson } = draft;
  const pins = pinnedPatch(env, reviewJson);
  if (!pins.ok) {
    return { kind: "cannotRun", error: pins.error };
  }
  const overview = draft.overview ?? undefined;
  const gated = await gateDraft(
    env,
    { repo: reviewJson.repo, head: pins.head, diagramProse: [overview, draft.layers] },
    {
      repo: reviewJson.repo,
      base: reviewJson.base,
      head: reviewJson.head,
      reviewedHead: pins.head,
      ...(reviewJson.pr === undefined ? {} : { pr: reviewJson.pr }),
      patch: pins.patch,
      comments: draft.comments,
      layers: draft.layers,
      overview,
    },
  );
  if (!gated.ok) {
    return { kind: "cannotRun", error: gated.error };
  }
  const result = gated.value;
  const map = folderMapOf(draft.locations, draft);
  const overviewWords = overviewWordsOf({ overview });
  if (!result.ok) {
    const pending = draft.overviewPending ? [NO_OVERVIEW_PROBLEM] : [];
    const located = [...pending, ...locatedProblems(result.problems, map)];
    return { kind: "problems", problems: result.problems, located, overviewWords };
  }
  const placed: Placed = {
    patch: pins.patch,
    warnings: result.warnings,
    map,
    chapters: chaptersOf(result.artifact.layers, draft.locations),
    hasLayers: result.artifact.layers.length > 0,
  };
  return draft.overviewPending
    ? { kind: "noOverview", ...placed }
    : { kind: "clean", overviewWords, ...placed };
}
