import { pinReview, type ReviewOrigin, type ReviewSourceCheck } from "../../shared/review";
import { repinSession } from "../../shared/session";
import { getDiff, resolveRefs, validateRepo } from "../git/ops";
import type { GitRunner } from "../git/runner";
import type { SessionStore } from "../sessions";
import type { RepoRelocations } from "./relocations";

export async function checkReviewSource(
  runner: GitRunner,
  path: string,
  origin: ReviewOrigin,
): Promise<ReviewSourceCheck> {
  const repo = await validateRepo(runner, path);
  if (!repo.ok) {
    return { kind: "repoMissing", failure: repo.failure };
  }
  const refs = await resolveRefs(runner, repo.value.path, [origin.base, origin.head]);
  if (!refs.ok) {
    return { kind: "repoMissing", failure: refs.failure };
  }
  if (refs.value.length > 0) {
    return { kind: "refsMissing", repo: repo.value, missing: refs.value };
  }
  if (origin.patch === null || origin.patch.length === 0) {
    return { kind: "live", repo: repo.value };
  }
  const derived = await getDiff(runner, repo.value.path, {
    kind: "reviewRefs",
    base: origin.base,
    head: origin.head,
  });
  return derived.ok && derived.value.patch === origin.patch
    ? { kind: "live", repo: repo.value }
    : { kind: "patchDiffers", repo: repo.value };
}

function usefulness(check: ReviewSourceCheck): number {
  switch (check.kind) {
    case "live":
      return 3;
    case "patchDiffers":
      return 2;
    case "refsMissing":
      return 1;
    case "repoMissing":
      return 0;
  }
}

export type ReviewSourceDeps = { runner: GitRunner; relocations: RepoRelocations };

export async function findReviewSource(
  deps: ReviewSourceDeps,
  origin: ReviewOrigin,
  { override, current }: { override: string | null; current: string | null },
): Promise<ReviewSourceCheck> {
  const authored = origin.repo.path;
  const remembered = deps.relocations.get(authored);
  const others = [...new Set([override, remembered, current])].filter(
    (path): path is string => path !== null && path !== authored,
  );

  const checks: ReviewSourceCheck[] = [];
  for (const path of others) {
    const check = await checkReviewSource(deps.runner, path, origin);
    if (check.kind === "live") {
      if (path === override) {
        deps.relocations.remember(authored, check.repo.path);
      }
      return check;
    }
    if (path === remembered && check.kind === "repoMissing" && check.failure.code === "notARepo") {
      deps.relocations.forget(authored);
    }
    checks.push(check);
  }

  const own = await checkReviewSource(deps.runner, authored, origin);
  if (own.kind === "live") {
    return own;
  }
  const ordered = override === null ? [own, ...checks] : [...checks, own];
  return ordered.reduce((best, check) => (usefulness(check) > usefulness(best) ? check : best));
}

export async function repinReviewSessions(
  deps: ReviewSourceDeps & { store: SessionStore },
): Promise<void> {
  for (const listed of deps.store.list().sessions) {
    const origin = listed.reviewOrigin;
    if (origin === null || origin.patch === null || origin.patch.length === 0) {
      continue;
    }
    const check = await findReviewSource(deps, origin, {
      override: null,
      current: listed.source.repo.path,
    });
    const pin = pinReview(origin, check);
    const session = deps.store.list().sessions.find((candidate) => candidate.id === listed.id);
    if (!pin.ok || session === undefined) {
      continue;
    }
    const repinned = repinSession(session, pin);
    if (repinned !== session) {
      deps.store.update(repinned);
    }
  }
}
