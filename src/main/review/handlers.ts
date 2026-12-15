import { BrowserWindow, dialog } from "electron";
import { randomUUID } from "node:crypto";
import { IpcChannel } from "../../shared/ipc";
import {
  pinReview,
  type ReviewOrigin,
  type ReviewSourceCheck,
  type ReviewStamp,
} from "../../shared/review";
import type {
  ReviewLocateRepoRequest,
  ReviewOpenFailure,
  ReviewOpenResponse,
} from "../../shared/review-ipc";
import { repinSession, type Session } from "../../shared/session";
import type { GitRunner } from "../git/runner";
import { registerIpcHandler } from "../ipc-registry";
import { worktreePullRequest } from "../pull-request/worktrees";
import type { SessionStore } from "../sessions";
import type { Archive } from "../archive";
import { importReviewFromPath, type ReviewOpenRequest } from "./guard";
import type { ProgressStore } from "./progress";
import { listRecentReviews, type RecentReads } from "./recent";
import type { RepoRelocations } from "./relocations";
import { checkReviewSource, findReviewSource } from "./source";

export type ReviewOpenDeps = {
  runner: GitRunner;
  store: SessionStore;
  progress: ProgressStore;
  relocations: RepoRelocations;
  worktreesDir: string;
  recentReads: RecentReads;
};

function reviewStamp(): ReviewStamp {
  return { newId: () => randomUUID() };
}

type ImportSessionResult =
  | { ok: true; session: Session; created: false }
  | { ok: true; session: Session; created: true; behind: boolean }
  | { ok: false; failure: ReviewOpenFailure };

const CANCELED: ReviewOpenResponse = { ok: true, value: { kind: "canceled" } };

async function importSession(
  deps: ReviewOpenDeps,
  request: ReviewOpenRequest,
  arrival: "front" | "behindIfPullRequest" = "front",
): Promise<ImportSessionResult> {
  const result = await importReviewFromPath(request.path, reviewStamp());
  if (!result.ok) {
    return result;
  }
  const open = deps.store.findByReviewPath(result.path);
  if (open !== null) {
    if (request.repo === null || open.reviewOrigin === null) {
      return { ok: true, session: open, created: false };
    }
    const relocated = await relocateSession(deps, open, open.reviewOrigin, request.repo);
    return relocated.ok
      ? { ok: true, session: relocated.session, created: false as const }
      : relocated;
  }

  const review = result.review;
  const pin = pinReview(
    review,
    await findReviewSource(deps, review, { override: request.repo, current: null }),
  );
  if (!pin.ok) {
    return { ok: false, failure: pin.failure };
  }
  const fromWorktree =
    review.pr === null ? await worktreePullRequest(deps.worktreesDir, review.repo.path) : null;
  const behind = arrival === "behindIfPullRequest" && (review.pr ?? fromWorktree) !== null;
  return {
    ok: true,
    created: true,
    session: deps.store.createFromReview(
      review,
      {
        path: result.path,
        progress: await deps.progress.read(result.path),
        repo: pin.repo,
        reviewDiff: pin.reviewDiff,
        worktreePullRequest: fromWorktree,
      },
      behind ? "background" : "front",
    ),
    behind,
  };
}

function locateFailure(check: Exclude<ReviewSourceCheck, { kind: "live" }>): ReviewOpenFailure {
  switch (check.kind) {
    case "repoMissing":
      return { code: "repoUnavailable", reason: check.failure };
    case "refsMissing":
      return { code: "refsUnavailable", missing: check.missing };
    case "patchDiffers":
      return { code: "patchMismatch" };
  }
}

type RelocateResult = { ok: true; session: Session } | { ok: false; failure: ReviewOpenFailure };

async function relocateSession(
  deps: ReviewOpenDeps,
  session: Session,
  origin: ReviewOrigin,
  localPath: string,
): Promise<RelocateResult> {
  const check = await checkReviewSource(deps.runner, localPath, origin);
  if (check.kind !== "live") {
    return { ok: false, failure: locateFailure(check) };
  }
  const pin = pinReview(origin, check);
  if (!pin.ok) {
    return { ok: false, failure: pin.failure };
  }
  if (check.repo.path !== origin.repo.path) {
    deps.relocations.remember(origin.repo.path, check.repo.path);
  }
  const repinned = repinSession(session, pin);
  if (repinned !== session) {
    deps.store.update(repinned);
  }
  return { ok: true, session: repinned };
}

export async function openReviewFromPath(
  deps: ReviewOpenDeps,
  request: ReviewOpenRequest,
): Promise<ReviewOpenResponse> {
  const result = await importSession(deps, request);
  return result.ok
    ? { ok: true, value: { kind: "opened", sessionId: result.session.id, created: result.created } }
    : { ok: false, failure: result.failure };
}

async function openReviewViaDialog(deps: ReviewOpenDeps): Promise<ReviewOpenResponse> {
  const options = {
    title: "Open Review",
    properties: ["openFile" as const, "openDirectory" as const],
    filters: [{ name: "Reviewer review", extensions: ["reviewer", "zip"] }],
  };
  const owner = BrowserWindow.getFocusedWindow();
  const picked = await (owner === null
    ? dialog.showOpenDialog(options)
    : dialog.showOpenDialog(owner, options));
  const file = picked.filePaths[0];
  if (picked.canceled || file === undefined) {
    return CANCELED;
  }
  return openReviewFromPath(deps, { path: file, repo: null });
}

async function pickRepository(): Promise<string | null> {
  const options = {
    title: "Locate Repository",
    message: "Choose where this review's repository is checked out on this machine.",
    buttonLabel: "Locate",
    properties: ["openDirectory" as const],
  };
  const owner = BrowserWindow.getFocusedWindow();
  const picked = await (owner === null
    ? dialog.showOpenDialog(options)
    : dialog.showOpenDialog(owner, options));
  const directory = picked.filePaths[0];
  return picked.canceled || directory === undefined ? null : directory;
}

export async function locateReviewRepo(
  deps: ReviewOpenDeps,
  request: ReviewLocateRepoRequest,
): Promise<ReviewOpenResponse> {
  if (request.kind === "artifact") {
    const picked = await pickRepository();
    return picked === null
      ? CANCELED
      : openReviewFromPath(deps, { path: request.path, repo: picked });
  }
  const find = (): Session | undefined =>
    deps.store.list().sessions.find((session) => session.id === request.sessionId);
  if (find()?.reviewOrigin == null) {
    return CANCELED;
  }
  const picked = await pickRepository();
  const session = find();
  if (picked === null || session === undefined || session.reviewOrigin === null) {
    return CANCELED;
  }
  const relocated = await relocateSession(deps, session, session.reviewOrigin, picked);
  return relocated.ok
    ? { ok: true, value: { kind: "opened", sessionId: session.id, created: false } }
    : { ok: false, failure: relocated.failure };
}

export function registerReviewIpcHandlers(deps: ReviewOpenDeps, archive: Archive): void {
  registerIpcHandler(IpcChannel.reviewOpen, () => openReviewViaDialog(deps));

  registerIpcHandler(IpcChannel.reviewOpenPath, ({ path }) =>
    openReviewFromPath(deps, { path, repo: null }),
  );

  registerIpcHandler(IpcChannel.reviewLocateRepo, (request) => locateReviewRepo(deps, request));

  registerIpcHandler(IpcChannel.reviewsRecent, async () =>
    archive.markRecents(await listRecentReviews(deps)),
  );
}

export async function importReviewSessionFromArg(
  deps: ReviewOpenDeps,
  request: ReviewOpenRequest,
): Promise<ReviewArrival | null> {
  const result = await importSession(
    deps,
    request,
    request.behind === true ? "behindIfPullRequest" : "front",
  );
  if (!result.ok) {
    console.error(`Open review from launch arg failed: ${result.failure.code}`);
    return null;
  }
  return { opened: result.session, behind: result.created && result.behind };
}

export type ReviewArrival = { opened: Session; behind: boolean };
