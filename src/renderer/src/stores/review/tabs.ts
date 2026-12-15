import type { StateCreator } from "zustand";
import type { TabCycleDirection, TabOrdinal } from "../../../../shared/ipc";
import type { SessionId } from "../../../../shared/session";
import { deriveSession } from "./effects";
import { withSlice, type Getter, type SessionSlice } from "./slice";
import type { ReviewState } from "./state";
import {
  activeTabStop,
  createStartTabIds,
  neighbourStop,
  nearestSessionStop,
  reconcileTabs,
  sameTabStop,
  type StartTabId,
  type TabStop,
} from "./tab-strip";

export type TabsSlice = {
  sessions: Record<SessionId, SessionSlice>;
  activeSessionId: SessionId | null;
  tabs: TabStop[];
  activeStartTabId: StartTabId | null;
  activateSession: (id: SessionId) => void;
  activateStartTab: (id: StartTabId) => void;
  openStartTab: () => void;
  closeStartTab: (id?: StartTabId) => void;
  closeSession: (sessionId?: SessionId) => void;
  reorderTabs: (tabs: TabStop[]) => void;
  activateTabByOrdinal: (ordinal: TabOrdinal) => void;
  cycleActiveSession: (direction: TabCycleDirection) => void;
};

function activateStop(get: Getter, stop: TabStop): void {
  if (stop.kind === "start") {
    get().activateStartTab(stop.id);
  } else {
    get().activateSession(stop.id);
  }
}

export const createTabsSlice: StateCreator<ReviewState, [], [], TabsSlice> = (set, get) => {
  const nextStartTabId = createStartTabIds();

  return {
    sessions: {},
    activeSessionId: null,
    tabs: [],
    activeStartTabId: null,

    activateSession: (id) => {
      const slice = get().sessions[id];
      if (slice === undefined) {
        return;
      }
      if (get().activeSessionId !== id) {
        set({ activeSessionId: id, activeStartTabId: null });
        get().scheduleActiveWriteBack();
      } else if (get().activeStartTabId !== null) {
        set({ activeStartTabId: null });
      }
      if (slice.needsDerive) {
        void deriveSession(set, get, id);
      }
    },

    activateStartTab: (id) => {
      if (get().tabs.some((stop) => stop.kind === "start" && stop.id === id)) {
        set({ activeStartTabId: id });
      }
    },

    openStartTab: () => {
      const id = nextStartTabId();
      set({ tabs: [...get().tabs, { kind: "start", id }], activeStartTabId: id });
    },

    closeStartTab: (startTabId) => {
      const id = startTabId ?? get().activeStartTabId;
      if (id === null) {
        return;
      }
      const tabs = get().tabs;
      const index = tabs.findIndex((stop) => stop.kind === "start" && stop.id === id);
      if (index === -1) {
        return;
      }
      const remaining = tabs.filter((_, position) => position !== index);
      if (get().activeStartTabId !== id) {
        set({ tabs: remaining });
        return;
      }
      const next = neighbourStop(tabs, index);
      set({ tabs: remaining, activeStartTabId: null });
      if (next !== null) {
        activateStop(get, next);
      }
    },

    closeSession: (sessionId) => {
      if (sessionId === undefined && get().activeStartTabId !== null) {
        get().closeStartTab();
        return;
      }
      withSlice(get, sessionId, (_slice, id) => {
        // Flush, not drop: progress outlives the tab and main must apply it before the delete.
        get().flushSessionWriteBack(id);
        const tabs = get().tabs;
        const index = tabs.findIndex((stop) => stop.kind === "session" && stop.id === id);
        const neighbour = index === -1 ? null : neighbourStop(tabs, index);
        const pointer = index === -1 ? null : nearestSessionStop(tabs, index);
        const remaining = { ...get().sessions };
        delete remaining[id];
        const wasPointer = get().activeSessionId === id;
        const onScreen = wasPointer && get().activeStartTabId === null;
        set({
          sessions: remaining,
          tabs: tabs.filter((stop) => stop.kind !== "session" || stop.id !== id),
          ...(wasPointer ? { activeSessionId: pointer } : {}),
        });
        void window.reviewer?.deleteSession({ id });
        if (wasPointer && pointer !== null) {
          get().scheduleActiveWriteBack();
        }
        if (onScreen && neighbour !== null) {
          activateStop(get, neighbour);
        }
      });
    },

    reorderTabs: (tabs) => {
      const sessionIds = Object.keys(get().sessions);
      const next = reconcileTabs(tabs, sessionIds);
      set({ tabs: next });
      void window.reviewer?.reorderSessions({
        ids: next.filter((stop) => stop.kind === "session").map((stop) => stop.id),
      });
    },

    activateTabByOrdinal: (ordinal) => {
      const stops = get().tabs;
      const stop = ordinal === 9 ? stops.at(-1) : stops[ordinal - 1];
      if (stop !== undefined) {
        activateStop(get, stop);
      }
    },

    cycleActiveSession: (direction) => {
      const state = get();
      const stops = state.tabs;
      const first = stops[0];
      if (first === undefined) {
        return;
      }
      const current = activeTabStop(state);
      if (current === null) {
        activateStop(get, first);
        return;
      }
      const index = stops.findIndex((stop) => sameTabStop(stop, current));
      const step = direction === "next" ? 1 : -1;
      const next = stops[(index + step + stops.length) % stops.length];
      if (next !== undefined && !sameTabStop(next, current)) {
        activateStop(get, next);
      }
    },
  };
};
