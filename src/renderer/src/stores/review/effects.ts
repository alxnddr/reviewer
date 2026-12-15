import { parsePatch, type PatchFile } from "../../../../shared/diff/patch";
import type {
  BranchesResponse,
  BranchName,
  CommitSelection,
  DiffSelection,
  LogResponse,
} from "../../../../shared/git";
import { hasPostable } from "../../../../shared/postable-comment";
import { settleGitHubCheck } from "../../lib/github-links";
import type { SessionId } from "../../../../shared/session";
import { planDiff, sameSelection } from "../../lib/diff-plan";
import { initialFolds } from "../../lib/initial-folds";
import { brushAfterWalk, logRangeFor, recoverReviewBrush } from "../../lib/log-range";
import type { BranchesState, DiffState, LogState } from "../../lib/load-state";
import { withCollapsed } from "../../lib/read-progress";
import { orFallback } from "../ipc-guard";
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

function keptFilePath(files: readonly PatchFile[], path: string | null): string | null {
  return files.some((file) => file.path === path) ? path : (files[0]?.path ?? null);
}

// Zero files from a non-empty patch is a parse failure, not an empty diff.
function emptyDiff(patch: string): DiffState {
  return { phase: patch.trim() === "" ? "empty" : "unreadable" };
}

function frozenLoad(
  slice: SessionSlice,
  sessionId: SessionId,
  patch: string,
  ticket: number,
): Partial<SessionSlice> {
  const files = parsePatch(patch, `${sessionId}:${ticket}`);
  return {
    requestTicket: ticket,
    selection: null,
    diff: files.length === 0 ? emptyDiff(patch) : { phase: "loaded", loadId: ticket, files },
    selectedFilePath: keptFilePath(files, slice.selectedFilePath),
    ...seedFolds(slice, files),
  };
}

const SETTLED_PHASES: ReadonlySet<DiffState["phase"]> = new Set(["loaded", "empty", "unreadable"]);

function commitSelectionAfter(
  slice: SessionSlice,
  selection: DiffSelection,
): CommitSelection | null {
  return selection.kind === "branches" ||
    selection.kind === "reviewRefs" ||
    slice.reviewOrigin !== null
    ? slice.commitSelection
    : selection;
}

function alreadyShown(slice: SessionSlice, selection: DiffSelection): boolean {
  return (
    sameSelection(slice.selection, selection) &&
    (slice.diff.phase === "loaded" || slice.diff.phase === "empty")
  );
}

export async function runDiffLoad(set: Setter, get: Getter, sessionId: SessionId): Promise<void> {
  const bridge = window.reviewer;
  const slice = get().sessions[sessionId];
  if (!bridge || slice === undefined) {
    return;
  }
  const plan = planDiff(slice);
  const ticket = slice.requestTicket + 1;
  if (plan.kind === "blocked" || plan.kind === "nothing") {
    setSlice(set, get, sessionId, {
      requestTicket: ticket,
      selection: null,
      diff:
        plan.kind === "blocked" ? { phase: "failed", failure: plan.failure } : { phase: "empty" },
      selectedFilePath: null,
    });
    return;
  }
  if (plan.kind === "frozenPatch") {
    if (!SETTLED_PHASES.has(slice.diff.phase)) {
      setSlice(set, get, sessionId, frozenLoad(slice, sessionId, plan.patch, ticket));
    }
    return;
  }
  if (alreadyShown(slice, plan.selection)) {
    return;
  }
  setSlice(set, get, sessionId, {
    requestTicket: ticket,
    selection: plan.selection,
    commitSelection: commitSelectionAfter(slice, plan.selection),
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
    setSlice(set, get, sessionId, { diff: emptyDiff(response.value.patch) });
    return;
  }
  setSlice(set, get, sessionId, {
    diff: { phase: "loaded", loadId: ticket, files },
    selectedFilePath: keptFilePath(files, current.selectedFilePath),
    ...seedFolds(current, files),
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
  const response = await orFallback(
    "The check against GitHub's diff failed:",
    () =>
      bridge.checkGitHubDiff({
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
      }),
    { ok: false, failure: { code: "unexpected" } } as const,
  );
  const current = get().sessions[sessionId];
  if (current === undefined || current.reviewOrigin !== slice.reviewOrigin) {
    return;
  }
  setSlice(set, get, sessionId, { githubCheck: settleGitHubCheck(current.githubCheck, response) });
}

export function logState(log: LogResponse): LogState {
  return log.ok
    ? { phase: "loaded", entries: log.value.entries }
    : { phase: "failed", failure: log.failure };
}

export function branchesState(branches: BranchesResponse): BranchesState {
  return branches.ok
    ? { phase: "loaded", list: branches.value }
    : { phase: "failed", failure: branches.failure };
}

export function checkedOutHead(branches: BranchesResponse): BranchName | null {
  return branches.ok ? (branches.value.currentBranch ?? branches.value.defaultBranch) : null;
}

function brushAfterDerive(
  current: SessionSlice,
  log: LogResponse,
): Pick<SessionSlice, "brush" | "reviewSubrange"> {
  if (!log.ok) {
    return { brush: null, reviewSubrange: current.reviewSubrange };
  }
  const review =
    current.reviewOrigin === null
      ? null
      : recoverReviewBrush(log.value.entries, current.reviewSubrange);
  return (
    review ?? {
      brush: brushAfterWalk(log.value.entries, current, false),
      reviewSubrange: current.reviewSubrange,
    }
  );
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
  // A frozen review's repo path may not exist on this machine (emitted elsewhere): ask git nothing.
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
  setSlice(set, get, sessionId, {
    log: logState(log),
    branches: branchesState(branches),
    ...brushAfterDerive(current, log),
    head: current.head ?? checkedOutHead(branches),
  });
  await runDiffLoad(set, get, sessionId);
}
