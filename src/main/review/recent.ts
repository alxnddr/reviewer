import { readdir, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { PullRequest } from "../../shared/pull-request";
import { repoDisplayName, type ReviewArtifact, type ReviewLayerInput } from "../../shared/review";
import { folderStamp } from "../../shared/node/review-store/folder";
import { loadReview } from "../../shared/node/review-store/read";
import { reviewsDir } from "../../shared/node/reviews-dir";
import { errnoCode } from "../../shared/errors";
import { reviewKindOf, type ReviewKind } from "../../shared/review-kind";
import type {
  RecentReview,
  RecentReviewSummary,
  RecentReviewsResponse,
} from "../../shared/review-ipc";
import { hasProgress, type ReviewProgressSummary } from "../../shared/review-progress";
import { pullRequestOfWorktree, realPath } from "../pull-request/worktrees";
import type { ProgressListing, ProgressStore } from "./progress";

export const RECENT_MAX = 200;

function countLayers(layers: readonly ReviewLayerInput[]): number {
  return layers.reduce((total, layer) => total + 1 + countLayers(layer.children), 0);
}

export type LocalFacts = { worktreesRoot: string | null; pending: number };

export type RecentSources = {
  progress: ProgressStore;
  worktreesDir: string;
  recentReads: RecentReads;
};

type ArtifactFacts = Omit<RecentReviewSummary, "pending">;

export function summarizeArtifact(
  artifact: ReviewArtifact,
  local: LocalFacts,
): RecentReviewSummary {
  return withLocalFacts(artifactFacts(artifact), local);
}

function withLocalFacts(facts: ArtifactFacts, local: LocalFacts): RecentReviewSummary {
  const worktreePr: PullRequest | null =
    local.worktreesRoot === null
      ? null
      : pullRequestOfWorktree(local.worktreesRoot, facts.repoPath);
  return { ...facts, pr: facts.pr ?? worktreePr, pending: local.pending };
}

function artifactFacts(artifact: ReviewArtifact): ArtifactFacts {
  return {
    repoPath: artifact.repo,
    repoName: repoDisplayName(artifact.repo),
    base: artifact.base,
    head: artifact.head,
    title: artifact.overview?.title ?? null,
    verdict: artifact.overview?.verdict ?? null,
    comments: artifact.comments.length,
    blocking: artifact.comments.filter((comment) => comment.severity === "blocking").length,
    layers: countLayers(artifact.layers),
    portable: artifact.patch !== undefined && artifact.patch.length > 0,
    pr: artifact.pr ?? null,
    reviewedHead: artifact.reviewedHead ?? null,
  };
}

type Candidate = { path: string; kind: ReviewKind; modified: number; size: number };

async function candidates(dir: string, names: readonly string[]): Promise<Candidate[]> {
  const stated = await Promise.all(
    names.map(async (name): Promise<Candidate | null> => {
      const kind = reviewKindOf(name);
      if (kind === null) {
        return null;
      }
      const path = join(dir, name);
      try {
        const stats = await stat(path);
        const agrees = kind === "folder" ? stats.isDirectory() : stats.isFile();
        return agrees ? { path, kind, modified: stats.mtimeMs, size: stats.size } : null;
      } catch {
        return null;
      }
    }),
  );
  return stated.filter((candidate): candidate is Candidate => candidate !== null);
}

type ReadCandidate = { path: string; modified: number; summary: RecentReviewSummary | null };

type KeptRead = { stamp: string; read: Promise<{ modified: number; facts: ArtifactFacts | null }> };

export type RecentReads = Map<string, KeptRead>;

export function createRecentReads(): RecentReads {
  return new Map();
}

async function stampOf(candidate: Candidate): Promise<string | null> {
  let real: string;
  try {
    real = await realpath(candidate.path);
  } catch {
    return null;
  }
  if (candidate.kind !== "folder") {
    return `${real}\0${candidate.size}\0${candidate.modified}`;
  }
  const walked = await folderStamp(real);
  return walked.ok
    ? `${real}\0${walked.stamp.modifiedMs}\0${walked.stamp.entries}\0${walked.stamp.bytes}`
    : null;
}

async function readFacts(
  candidate: Candidate,
): Promise<{ modified: number; facts: ArtifactFacts | null }> {
  const loaded = await loadReview(candidate.path, "tolerant");
  return loaded.ok
    ? { modified: loaded.modifiedMs, facts: artifactFacts(loaded.artifact) }
    : { modified: candidate.modified, facts: null };
}

async function readCandidate(
  candidate: Candidate,
  reads: RecentReads,
  local: LocalFacts,
): Promise<ReadCandidate> {
  const stamp = await stampOf(candidate);
  if (stamp === null) {
    reads.delete(candidate.path);
    return { path: candidate.path, modified: candidate.modified, summary: null };
  }
  let kept = reads.get(candidate.path);
  if (kept?.stamp !== stamp) {
    kept = { stamp, read: readFacts(candidate) };
    reads.set(candidate.path, kept);
  }
  const { modified, facts } = await kept.read;
  return {
    path: candidate.path,
    modified,
    summary: facts === null ? null : withLocalFacts(facts, local),
  };
}

type Dated = { path: string; modified: number };

function newestFirst(left: Dated, right: Dated): number {
  return right.modified - left.modified || left.path.localeCompare(right.path);
}

export async function listRecentReviews(
  { progress, worktreesDir, recentReads }: RecentSources,
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
): Promise<RecentReviewsResponse> {
  const dir = reviewsDir(env, home);

  let names: string[];
  try {
    names = await readdir(dir);
  } catch (error) {
    const missing = errnoCode(error) === "ENOENT";
    return { dir, reviews: [], truncated: 0, unreadable: !missing };
  }

  const found = await candidates(dir, names);
  found.sort(newestFirst);

  const kept = found.slice(0, RECENT_MAX);
  const shown = new Set(kept.map((candidate) => candidate.path));
  for (const path of recentReads.keys()) {
    if (!shown.has(path)) {
      recentReads.delete(path);
    }
  }
  const [listings, worktreesRoot] = await Promise.all([
    progress.summaries(kept.map((candidate) => candidate.path)),
    realPath(worktreesDir),
  ]);
  const read = await Promise.all(
    kept.map((candidate) =>
      readCandidate(candidate, recentReads, {
        worktreesRoot,
        pending: listings.get(candidate.path)?.pendingDrafts ?? 0,
      }),
    ),
  );
  read.sort(newestFirst);
  const reviews = read.map(
    (candidate): RecentReview => ({
      path: candidate.path,
      modified: new Date(candidate.modified).toISOString(),
      summary: candidate.summary,
      progress: tallyFor(listings, candidate.path),
    }),
  );

  void progress.prune(found.map((candidate) => candidate.path)).catch(() => {});

  return { dir, reviews, truncated: found.length - kept.length, unreadable: false };
}

function tallyFor(
  listings: ReadonlyMap<string, ProgressListing>,
  path: string,
): ReviewProgressSummary | null {
  const tally = listings.get(path)?.tally;
  return tally !== undefined && hasProgress(tally) ? tally : null;
}
