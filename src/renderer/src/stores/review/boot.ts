import type { StateCreator } from "zustand";
import { samePullRequest, type PullRequest } from "../../../../shared/pull-request";
import type { SessionId, SessionSnapshot } from "../../../../shared/session";
import { checkGitHubDiff, deriveSession, readPrHead } from "./effects";
import { reseatedSlice, restoredSlice } from "./slice-factory";
import type { Getter, SessionSlice, Setter } from "./slice";
import type { ReviewState } from "./state";
import { claimStartTabSlot, reconcileTabs } from "./tab-strip";

export type BootPhase = "pending" | "hydrating" | "ready";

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
  let snapshot: SessionSnapshot;
  try {
    snapshot = await bridge.listSessions();
  } catch (error) {
    console.error("Session hydration failed:", error);
    set({ boot: "ready", openFailure: { code: "unexpected" } });
    return null;
  }
  const sessions: Record<SessionId, SessionSlice> = {};
  for (const session of snapshot.sessions) {
    sessions[session.id] = restoredSlice(session);
  }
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

export const createBootSlice: StateCreator<ReviewState, [], [], BootSlice> = (set, get) => {
  let hydration: Promise<SessionId | null> | null = null;

  return {
    boot: "pending",

    hydrate: async () => {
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
      if (hydration !== null) {
        await hydration.catch(() => {});
      }
      let snapshot: SessionSnapshot;
      try {
        snapshot = await bridge.listSessions();
      } catch (error) {
        console.error("Session re-list failed:", error);
        return;
      }
      const existing = get().sessions;
      const sessions: Record<SessionId, SessionSlice> = {};
      for (const session of snapshot.sessions) {
        const live = existing[session.id];
        sessions[session.id] =
          live === undefined ? restoredSlice(session) : reseatedSlice(live, session);
      }
      const current = get().activeSessionId;
      const nextActive =
        snapshot.activeSessionId !== null && sessions[snapshot.activeSessionId] !== undefined
          ? snapshot.activeSessionId
          : current !== null && sessions[current] !== undefined
            ? current
            : null;
      const from = get().activeStartTabId;
      const arrived = nextActive !== null && existing[nextActive] === undefined;
      const reconciled = reconcileTabs(get().tabs, Object.keys(sessions));
      set({
        boot: "ready",
        sessions,
        tabs:
          from !== null && arrived && nextActive !== null
            ? claimStartTabSlot(reconciled, from, nextActive)
            : reconciled,
        activeSessionId: nextActive,
        ...(from !== null && arrived ? { activeStartTabId: null } : {}),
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
