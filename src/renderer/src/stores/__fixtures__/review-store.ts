import { afterEach, beforeEach, vi } from "vitest";
import type { ReviewerBridge } from "../../../../shared/ipc";
import type { Session, SessionSnapshot } from "../../../../shared/session";
import { NO_PROGRESS } from "../../../../shared/review-progress";
import { SHA_A } from "./bridge";
import { createReviewStore, type ReviewStore, type SessionSlice } from "../review";

export const ID_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
export const ID_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
export const ID_C = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

export const DERIVED = { needsDerive: false, requestTicket: 1 } satisfies Partial<SessionSlice>;

export let store: ReviewStore;

export function active(): SessionSlice {
  const state = store.getState();
  if (state.activeSessionId === null) {
    throw new Error("no active session");
  }
  const found = state.sessions[state.activeSessionId];
  if (found === undefined) {
    throw new Error("active session id names no slice");
  }
  return found;
}

export function slice(id: string): SessionSlice {
  const found = store.getState().sessions[id];
  if (found === undefined) {
    throw new Error(`no slice for ${id}`);
  }
  return found;
}

export function patchActive(partial: Partial<SessionSlice>): void {
  const state = store.getState();
  const current = active();
  store.setState({
    sessions: { ...state.sessions, [current.id]: { ...current, ...partial } },
  });
}

export function giveAgentPostable(commentId: string, postable: string): void {
  const state = store.getState();
  const current = active();
  if (state.activeSessionId === null) {
    throw new Error("no active session");
  }
  store.setState({
    sessions: {
      ...state.sessions,
      [state.activeSessionId]: {
        ...current,
        comments: current.comments.map((comment) =>
          comment.id === commentId ? { ...comment, postable } : comment,
        ),
      },
    },
  });
}

export async function openFixtureRepo(bridge: ReviewerBridge): Promise<void> {
  vi.stubGlobal("window", { reviewer: bridge });
  await store.getState().openRepository();
}

export function storedSession(
  id: string,
  repoPath: string,
  overrides: Partial<Session> = {},
): Session {
  return {
    id,
    source: { kind: "local", repo: { path: repoPath, name: repoPath.slice(1) } },
    base: null,
    head: null,
    commitSelection: null,
    selectedFilePath: null,
    scrollTop: 0,
    comments: [],
    layers: [],
    overview: null,
    reviewDiff: null,
    reviewSubrange: null,
    reviewOrigin: null,
    reviewPath: null,
    ...NO_PROGRESS,
    ...overrides,
  };
}

export function refsReviewSession(
  id: string,
  repoPath: string,
  base: string,
  head: string,
): Session {
  return storedSession(id, repoPath, {
    reviewDiff: { kind: "refs", base, head },
    reviewOrigin: {
      repo: { path: repoPath, name: repoPath.slice(1) },
      base,
      head,
      patch: null,
      reviewedHead: null,
      pr: null,
    },
  });
}

export function frozenReviewSession(id: string, repoPath: string, patch: string): Session {
  return storedSession(id, repoPath, {
    reviewDiff: { kind: "frozenPatch", patch },
    reviewOrigin: {
      repo: { path: repoPath, name: repoPath.slice(1) },
      base: "main",
      head: SHA_A,
      patch,
      reviewedHead: null,
      pr: null,
    },
  });
}

export async function hydrateWith(
  bridge: ReviewerBridge,
  snapshot: SessionSnapshot,
): Promise<void> {
  vi.mocked(bridge.listSessions).mockResolvedValue(snapshot);
  vi.stubGlobal("window", { reviewer: bridge });
  store.setState({ boot: "pending" });
  await store.getState().hydrate();
}

export function totalBridgeCalls(bridge: ReviewerBridge): number {
  return Object.values(bridge).reduce(
    (sum, member) => sum + (vi.isMockFunction(member) ? member.mock.calls.length : 0),
    0,
  );
}

export function freshStorePerTest(): void {
  beforeEach(() => {
    store = createReviewStore();
  });
  afterEach(() => {
    // Drop pending write-backs: a surviving debounce timer fires against the next test's window.
    store.getState().cancelWriteBacks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });
}
