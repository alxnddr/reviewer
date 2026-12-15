import { parsePatch, type PatchFile } from "../../../../shared/diff/patch";
import type { GitHubDiffCheckResponse } from "../../../../shared/github-ipc";
import { hasPostable } from "../../../../shared/postable-comment";
import { settleGitHubCheck } from "../../lib/github-links";
import type { SessionId } from "../../../../shared/session";
import { planDiff, sameSelection } from "../../lib/diff-plan";
import { initialFolds } from "../../lib/initial-folds";
import { brushAfterWalk, logRangeFor, recoverReviewBrush } from "../../lib/log-range";
import { withCollapsed } from "../../lib/read-progress";
import { setSlice, type Getter, type SessionSlice, type Setter } from "./slice";

function seedFolds(slice: SessionSlice, files: readonly PatchFile[]): Partial<SessionSlice> {
  if (slice.foldsSeeded || files.length === 0) {
    return {};
  }
  return {
    collapsedFiles: withCollapsed(slice.collapsedFiles, initialFolds(files, slice.layers), true),
    foldsSeeded: true,
  };
}

export async function runDiffLoad(set: Setter, get: Getter, sessionId: SessionId): Promise<void> {
  const bridge = window.reviewer;
  const slice = get().sessions[sessionId];
  if (!bridge || slice === undefined) {
    return;
  }
  const plan = planDiff(slice);
  const ticket = slice.requestTicket + 1;
  if (plan.kind === "blocked") {
    setSlice(set, get, sessionId, {
      requestTicket: ticket,
      selection: null,
      diff: { phase: "failed", failure: plan.failure },
      selectedFilePath: null,
    });
    return;
  }
  if (plan.kind === "nothing") {
    setSlice(set, get, sessionId, {
      requestTicket: ticket,
      selection: null,
      diff: { phase: "empty" },
      selectedFilePath: null,
    });
    return;
  }
  if (plan.kind === "frozenPatch") {
    if (
      slice.diff.phase === "loaded" ||
      slice.diff.phase === "empty" ||
      slice.diff.phase === "unreadable"
    ) {
      return;
    }
    const frozenFiles = parsePatch(plan.patch, `${sessionId}:${ticket}`);
    const seed = seedFolds(slice, frozenFiles);
    setSlice(set, get, sessionId, {
      requestTicket: ticket,
      selection: null,
      diff:
        frozenFiles.length === 0
          ? { phase: plan.patch.trim() === "" ? "empty" : "unreadable" }
          : { phase: "loaded", loadId: ticket, files: frozenFiles },
      selectedFilePath: frozenFiles.some((file) => file.path === slice.selectedFilePath)
        ? slice.selectedFilePath
        : (frozenFiles[0]?.path ?? null),
      ...seed,
    });
    return;
  }
  if (
    sameSelection(slice.selection, plan.selection) &&
    (slice.diff.phase === "loaded" || slice.diff.phase === "empty")
  ) {
    return;
  }

  setSlice(set, get, sessionId, {
    requestTicket: ticket,
    selection: plan.selection,
    commitSelection:
      plan.selection.kind === "branches" ||
      plan.selection.kind === "reviewRefs" ||
      slice.reviewOrigin !== null
        ? slice.commitSelection
        : plan.selection,
    diff: { phase: "loading" },
  });

  const response = await bridge.getDiff({ repoPath: slice.repo.path, selection: plan.selection });
  const current = get().sessions[sessionId];
  if (current === undefined || current.requestTicket !== ticket) {
    return;
  }
  if (!response.ok) {
    setSlice(set, get, sessionId, { diff: { phase: "failed", failure: response.failure } });
    return;
  }
  const files = parsePatch(response.value.patch, `${sessionId}:${ticket}`);
  if (files.length === 0) {
    setSlice(set, get, sessionId, {
      diff: { phase: response.value.patch.trim() === "" ? "empty" : "unreadable" },
    });
    return;
  }
  const seed = seedFolds(current, files);
  setSlice(set, get, sessionId, {
    diff: { phase: "loaded", loadId: ticket, files },
    selectedFilePath: files.some((file) => file.path === current.selectedFilePath)
      ? current.selectedFilePath
      : (files[0]?.path ?? null),
    ...seed,
  });
}

export async function reloadLog(set: Setter, get: Getter, sessionId: SessionId): Promise<void> {
  const bridge = window.reviewer;
  const slice = get().sessions[sessionId];
  if (!bridge || slice === undefined) {
    return;
  }
  const ticket = slice.logTicket + 1;
  setSlice(set, get, sessionId, { logTicket: ticket, log: { phase: "loading" } });
  const log = await bridge.getCommitLog({
    repoPath: slice.repo.path,
    range: logRangeFor(slice),
  });
  const current = get().sessions[sessionId];
  if (
    current === undefined ||
    current.logTicket !== ticket ||
    current.head !== slice.head ||
    current.base !== slice.base
  ) {
    return;
  }
  if (!log.ok) {
    setSlice(set, get, sessionId, { log: { phase: "failed", failure: log.failure }, brush: null });
    await runDiffLoad(set, get, sessionId);
    return;
  }
  const entries = log.value.entries;
  setSlice(set, get, sessionId, {
    log: { phase: "loaded", entries },
    brush: brushAfterWalk(entries, current, true),
  });
  await runDiffLoad(set, get, sessionId);
}

export async function readPrHead(set: Setter, get: Getter, sessionId: SessionId): Promise<void> {
  const bridge = window.reviewer;
  const slice = get().sessions[sessionId];
  const pr = slice?.reviewOrigin?.pr ?? null;
  if (!bridge || slice === undefined || pr === null || slice.reviewDiff?.kind === "frozenPatch") {
    return;
  }
  const response = await bridge.getPullRequestHead({
    repoPath: slice.repo.path,
    pullRequest: pr,
  });
  const current = get().sessions[sessionId];
  if (current === undefined || current.repo.path !== slice.repo.path) {
    return;
  }
  const prHead = response.ok ? response.value : null;
  if (current.prHead !== prHead) {
    setSlice(set, get, sessionId, { prHead });
  }
}

export async function checkGitHubDiff(
  set: Setter,
  get: Getter,
  sessionId: SessionId,
  options: { fresh?: boolean } = {},
): Promise<void> {
  const bridge = window.reviewer;
  const slice = get().sessions[sessionId];
  const pr = slice?.reviewOrigin?.pr ?? null;
  const reviewedHead = slice?.reviewOrigin?.reviewedHead ?? null;
  if (
    !bridge ||
    slice === undefined ||
    pr === null ||
    reviewedHead === null ||
    !slice.comments.some(hasPostable)
  ) {
    return;
  }
  let response: GitHubDiffCheckResponse;
  try {
    response = await bridge.checkGitHubDiff({
      pullRequest: pr,
      reviewedHead,
      ...(options.fresh === true ? { fresh: true } : {}),
      anchors: slice.comments.map(({ id, file, side, startLine, endLine }) => ({
        id,
        file,
        side,
        startLine,
        endLine,
      })),
    });
  } catch (error) {
    console.error("The check against GitHub's diff failed:", error);
    response = { ok: false, failure: { code: "unexpected" } };
  }
  const current = get().sessions[sessionId];
  if (current === undefined || current.reviewOrigin !== slice.reviewOrigin) {
    return;
  }
  setSlice(set, get, sessionId, { githubCheck: settleGitHubCheck(current.githubCheck, response) });
}

export async function deriveSession(set: Setter, get: Getter, sessionId: SessionId): Promise<void> {
  const bridge = window.reviewer;
  const slice = get().sessions[sessionId];
  if (!bridge || slice === undefined || !slice.needsDerive) {
    return;
  }
  void checkGitHubDiff(set, get, sessionId);
  if (slice.reviewOrigin?.pr != null && slice.comments.some(hasPostable)) {
    void get().refreshPosted(sessionId);
  }
  if (slice.reviewDiff?.kind === "frozenPatch") {
    setSlice(set, get, sessionId, { needsDerive: false, diff: { phase: "loading" } });
    await runDiffLoad(set, get, sessionId);
    return;
  }

  setSlice(set, get, sessionId, {
    needsDerive: false,
    log: { phase: "loading" },
    branches: { phase: "loading" },
    diff: { phase: "loading" },
  });

  const range = logRangeFor(slice);
  void readPrHead(set, get, sessionId);
  const [log, branches] = await Promise.all([
    bridge.getCommitLog({ repoPath: slice.repo.path, range }),
    bridge.listBranches({ repoPath: slice.repo.path }),
  ]);
  const current = get().sessions[sessionId];
  if (current === undefined) {
    return;
  }
  const review =
    current.reviewOrigin !== null && log.ok
      ? recoverReviewBrush(log.value.entries, current.reviewSubrange)
      : null;
  setSlice(set, get, sessionId, {
    log: log.ok
      ? { phase: "loaded", entries: log.value.entries }
      : { phase: "failed", failure: log.failure },
    branches: branches.ok
      ? { phase: "loaded", list: branches.value }
      : { phase: "failed", failure: branches.failure },
    brush:
      review === null
        ? log.ok
          ? brushAfterWalk(log.value.entries, current, false)
          : null
        : review.brush,
    reviewSubrange: review === null ? current.reviewSubrange : review.reviewSubrange,
    head:
      current.head ??
      (branches.ok ? (branches.value.currentBranch ?? branches.value.defaultBranch) : null),
  });
  await runDiffLoad(set, get, sessionId);
}
