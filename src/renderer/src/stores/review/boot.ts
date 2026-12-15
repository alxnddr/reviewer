import type { StateCreator } from "zustand";
import { samePullRequest, type PullRequest } from "../../../../shared/pull-request";
import type { SessionId, SessionSnapshot } from "../../../../shared/session";
import { checkGitHubDiff, deriveSession, readPrHead } from "./effects";
import { reseatedSlice, restoredSlice } from "./slice-factory";
import type { Getter, SessionSlice, Setter } from "./slice";
import type { ReviewState } from "./state";
import { claimStartTabSlot, reconcileTabs } from "./tab-strip";
import { orFallback } from "../ipc-guard";

type BootPhase = "pending" | "hydrating" | "ready";

export type BootSlice = {
  boot: BootPhase;
  hydrate: () => Promise<void>;
  syncSessions: () => Promise<void>;
  refreshPullRequestHeads: (pr: PullRequest) => Promise<void>;
};

async function restoreSessions(set: Setter, get: Getter): Promise<SessionId | null> {
  const bridge = window.reviewer;
  if (!bridge) {
    set({ boot: "ready" });
    return null;
  }
  const snapshot = await orFallback("Session hydration failed:", () => bridge.listSessions(), null);
  if (snapshot === null) {
    set({ boot: "ready", openFailure: { code: "unexpected" } });
    return null;
  }
  const sessions: Record<SessionId, SessionSlice> = {};
  for (const session of snapshot.sessions) {
    sessions[session.id] = restoredSlice(session);
  }
  // Main's salvage can drop the active session; fall back to the first.
  const restoredActive = snapshot.activeSessionId ?? snapshot.sessions[0]?.id ?? null;
  set({
    boot: "ready",
    sessions,
    tabs: snapshot.sessions.map((session) => ({ kind: "session", id: session.id })),
    activeSessionId: restoredActive,
    activeStartTabId: null,
  });
  if (restoredActive !== null && snapshot.activeSessionId === null) {
    get().scheduleActiveWriteBack();
  }
  return restoredActive;
}

function nextActiveId(
  snapshot: SessionSnapshot,
  current: SessionId | null,
  sessions: Record<SessionId, SessionSlice>,
): SessionId | null {
  if (snapshot.activeSessionId !== null && sessions[snapshot.activeSessionId] !== undefined) {
    return snapshot.activeSessionId;
  }
  return current !== null && sessions[current] !== undefined ? current : null;
}

export const createBootSlice: StateCreator<ReviewState, [], [], BootSlice> = (set, get) => {
  let hydration: Promise<SessionId | null> | null = null;

  return {
    boot: "pending",

    hydrate: async () => {
      // pending gates StrictMode's double effect; hydrating keeps the start screen from flashing.
      if (get().boot !== "pending") {
        return;
      }
      set({ boot: "hydrating" });
      const restore = restoreSessions(set, get);
      hydration = restore;
      let restoredActive: SessionId | null;
      try {
        restoredActive = await restore;
      } finally {
        hydration = null;
      }
      if (restoredActive !== null) {
        await deriveSession(set, get, restoredActive);
      }
    },

    syncSessions: async () => {
      const bridge = window.reviewer;
      if (!bridge) {
        return;
      }
      // A push mid-restore waits: the restore replaces sessions wholesale and would drop it.
      if (hydration !== null) {
        await hydration.catch(() => {});
      }
      const snapshot = await orFallback(
        "Session re-list failed:",
        () => bridge.listSessions(),
        null,
      );
      if (snapshot === null) {
        return;
      }
      const existing = get().sessions;
      const sessions: Record<SessionId, SessionSlice> = {};
      for (const session of snapshot.sessions) {
        const live = existing[session.id];
        sessions[session.id] =
          live === undefined ? restoredSlice(session) : reseatedSlice(live, session);
      }
      const nextActive = nextActiveId(snapshot, get().activeSessionId, sessions);
      const from = get().activeStartTabId;
      const reconciled = reconcileTabs(get().tabs, Object.keys(sessions));
      // Only a newly arrived active session takes the focused start tab's slot.
      const claimsSlot = from !== null && nextActive !== null && existing[nextActive] === undefined;
      set({
        boot: "ready",
        sessions,
        tabs: claimsSlot ? claimStartTabSlot(reconciled, from, nextActive) : reconciled,
        activeSessionId: nextActive,
        ...(claimsSlot ? { activeStartTabId: null } : {}),
      });
      if (nextActive !== null && sessions[nextActive]?.needsDerive === true) {
        await deriveSession(set, get, nextActive);
      }
    },

    refreshPullRequestHeads: async (pr) => {
      const ids = Object.values(get().sessions)
        .filter((slice) => {
          const reviewed = slice.reviewOrigin?.pr ?? null;
          return !slice.needsDerive && reviewed !== null && samePullRequest(reviewed, pr);
        })
        .map((slice) => slice.id);
      await Promise.all(
        ids.flatMap((id) => [
          readPrHead(set, get, id),
          checkGitHubDiff(set, get, id, { fresh: true }),
        ]),
      );
    },
  };
};
