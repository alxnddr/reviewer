import type { StateCreator } from "zustand";
import type { GitFailure } from "../../../../shared/git";
import type {
  ReviewLocateRepoRequest,
  ReviewOpenFailure,
  ReviewOpenResponse,
} from "../../../../shared/review-ipc";
import type { SessionId } from "../../../../shared/session";
import { failureInvitesLocate } from "../../lib/review-open-failure-message";
import { branchesState, checkedOutHead, logState, runDiffLoad } from "./effects";
import { createSessionSlice } from "./slice-factory";
import { setSlice } from "./slice";
import type { ReviewState } from "./state";
import { claimStartTabSlot, reconcileTabs } from "./tab-strip";

export type OpenSlice = {
  openFailure: GitFailure | null;
  reviewOpenFailure: ReviewOpenFailure | null;
  reviewOpenLocate: ReviewLocateRepoRequest | null;
  revealedSession: { id: SessionId; nonce: number } | null;
  openRepository: () => Promise<void>;
  openReview: () => Promise<void>;
  openReviewByPath: (path: string) => Promise<void>;
  openDroppedFile: (file: File) => Promise<void>;
  locateReviewRepository: (target: ReviewLocateRepoRequest) => Promise<void>;
  clearOpenFailure: () => void;
  clearReviewOpenFailure: () => void;
};

export const createOpenSlice: StateCreator<ReviewState, [], [], OpenSlice> = (set, get) => {
  let revealSequence = 0;
  const nextRevealNonce = (): number => (revealSequence += 1);

  const applyReviewOpen = async (
    response: ReviewOpenResponse,
    locate: ReviewLocateRepoRequest | null,
  ): Promise<void> => {
    if (!response.ok) {
      set({
        reviewOpenFailure: response.failure,
        reviewOpenLocate: locate !== null && failureInvitesLocate(response.failure) ? locate : null,
      });
      return;
    }
    if (response.value.kind === "canceled") {
      return;
    }
    set({ reviewOpenFailure: null, reviewOpenLocate: null });
    const { sessionId, created } = response.value;
    const from = get().activeStartTabId;
    await get().syncSessions();
    get().activateSession(sessionId);
    if (created) {
      return;
    }
    set({ revealedSession: { id: sessionId, nonce: nextRevealNonce() } });
    if (from !== null) {
      get().closeStartTab(from);
    }
  };

  return {
    openFailure: null,
    reviewOpenFailure: null,
    reviewOpenLocate: null,
    revealedSession: null,

    openRepository: async () => {
      const bridge = window.reviewer;
      if (!bridge) {
        return;
      }
      const opened = await bridge.openRepo();
      if (!opened.ok) {
        set({ openFailure: opened.failure });
        return;
      }
      if (opened.value.kind === "canceled") {
        return;
      }
      const repo = opened.value.repo;
      const from = get().activeStartTabId;
      // Only a plain session matches; a review of the same repo is its own tab.
      const existing = Object.values(get().sessions).find(
        (slice) => slice.reviewOrigin === null && slice.repo.path === repo.path,
      );
      if (existing !== undefined) {
        set({
          openFailure: null,
          revealedSession: { id: existing.id, nonce: nextRevealNonce() },
        });
        get().activateSession(existing.id);
        if (from !== null) {
          get().closeStartTab(from);
        }
        return;
      }
      const session = await bridge.createSession({ source: { kind: "local", repo } });
      const slice = createSessionSlice(
        { id: session.id, repo },
        {
          log: { phase: "loading" },
          branches: { phase: "loading" },
          diff: { phase: "loading" },
          needsDerive: false,
        },
      );
      const sessions = { ...get().sessions, [session.id]: slice };
      set({
        sessions,
        activeSessionId: session.id,
        tabs: (() => {
          const appended = reconcileTabs(get().tabs, Object.keys(sessions));
          return from === null ? appended : claimStartTabSlot(appended, from, session.id);
        })(),
        activeStartTabId: null,
        openFailure: null,
      });

      const [log, branches] = await Promise.all([
        bridge.getCommitLog({ repoPath: repo.path, range: null }),
        bridge.listBranches({ repoPath: repo.path }),
      ]);
      const current = get().sessions[session.id];
      if (current === undefined) {
        return;
      }
      setSlice(set, get, session.id, {
        log: logState(log),
        branches: branchesState(branches),
        brush: log.ok && log.value.entries.length > 0 ? { anchor: 0, focus: 0 } : null,
        head: checkedOutHead(branches),
      });
      await runDiffLoad(set, get, session.id);
    },

    openReview: async () => {
      const bridge = window.reviewer;
      if (!bridge) {
        return;
      }
      await applyReviewOpen(await bridge.openReview(), null);
    },

    openReviewByPath: async (path) => {
      const bridge = window.reviewer;
      if (!bridge) {
        return;
      }
      await applyReviewOpen(await bridge.openReviewByPath({ path }), { kind: "artifact", path });
    },

    openDroppedFile: async (file) => {
      const bridge = window.reviewer;
      if (!bridge) {
        return;
      }
      const path = bridge.getPathForFile(file);
      if (path === null) {
        set({ reviewOpenFailure: { code: "unreadable" }, reviewOpenLocate: null });
        return;
      }
      await get().openReviewByPath(path);
    },

    locateReviewRepository: async (target) => {
      const bridge = window.reviewer;
      if (!bridge) {
        return;
      }
      if (target.kind === "session") {
        get().flushSessionWriteBack(target.sessionId);
      }
      const response = await bridge.locateReviewRepo(target);
      if (target.kind === "artifact" || !response.ok) {
        await applyReviewOpen(response, target);
        return;
      }
      if (response.value.kind === "canceled") {
        return;
      }
      set({ reviewOpenFailure: null, reviewOpenLocate: null });
      await get().syncSessions();
    },

    clearOpenFailure: () => {
      set({ openFailure: null });
    },

    clearReviewOpenFailure: () => {
      set({ reviewOpenFailure: null, reviewOpenLocate: null });
    },
  };
};
