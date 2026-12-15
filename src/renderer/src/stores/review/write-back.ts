import type { StateCreator } from "zustand";
import { createDebouncer, createKeyedDebouncer } from "../../../../shared/debounce";
import type { SessionId } from "../../../../shared/session";
import { persistedSession } from "../../lib/session-projection";
import type { Getter } from "./slice";
import type { ReviewState } from "./state";

export const WRITE_BACK_DEBOUNCE_MS = 500;

function sendSessionWriteBack(get: Getter, sessionId: SessionId): void {
  const bridge = window.reviewer;
  const slice = get().sessions[sessionId];
  if (!bridge || slice === undefined) {
    return;
  }
  void bridge.updateSession(persistedSession(slice));
}

function sendActiveWriteBack(get: Getter): void {
  const bridge = window.reviewer;
  const id = get().activeSessionId;
  if (!bridge || id === null) {
    return;
  }
  void bridge.setActiveSession({ id });
}

export type WriteBackSlice = {
  scheduleSessionWriteBack: (sessionId: SessionId) => void;
  flushSessionWriteBack: (sessionId: SessionId) => void;
  scheduleActiveWriteBack: () => void;
  flushWriteBacks: () => void;
  cancelWriteBacks: () => void;
};

export const createWriteBackSlice: StateCreator<ReviewState, [], [], WriteBackSlice> = (
  _set,
  get,
) => {
  // Keyed per session so one tab's activity cannot coalesce away another's write.
  const sessionWriteBacks = createKeyedDebouncer<SessionId>({
    delayMs: WRITE_BACK_DEBOUNCE_MS,
    onFire: (sessionId) => {
      sendSessionWriteBack(get, sessionId);
    },
  });
  const activeWriteBack = createDebouncer({
    delayMs: WRITE_BACK_DEBOUNCE_MS,
    onFire: () => {
      sendActiveWriteBack(get);
    },
  });

  return {
    scheduleSessionWriteBack: (sessionId) => {
      sessionWriteBacks.notify(sessionId);
    },

    flushSessionWriteBack: (sessionId) => {
      sessionWriteBacks.flush(sessionId);
    },

    scheduleActiveWriteBack: () => {
      activeWriteBack.notify();
    },

    flushWriteBacks: () => {
      sessionWriteBacks.flushAll();
      activeWriteBack.flush();
    },

    cancelWriteBacks: () => {
      sessionWriteBacks.cancelAll();
      activeWriteBack.cancel();
    },
  };
};
