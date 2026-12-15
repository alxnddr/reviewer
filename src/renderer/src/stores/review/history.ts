import type { StateCreator } from "zustand";
import type { SessionId } from "../../../../shared/session";
import {
  canTravel,
  NO_HISTORY,
  placeOf,
  type History,
  type HistoryDirection,
  type LivePosition,
  type Place,
} from "../../lib/history";
import { moveSlice, selectActiveSlice, travelTo, withSlice, type SessionSlice } from "./slice";
import type { ReviewState } from "./state";

export type PlaceReader = () => LivePosition;

export type HistorySlice = {
  registerPlaceReader: (sessionId: SessionId, reader: PlaceReader) => () => void;
  herePlace: (slice: SessionSlice) => Place;
  goBack: (sessionId?: SessionId) => void;
  goForward: (sessionId?: SessionId) => void;
};

export const createHistorySlice: StateCreator<ReviewState, [], [], HistorySlice> = (set, get) => {
  const readers = new Map<SessionId, PlaceReader>();

  const go = (direction: HistoryDirection, sessionId: SessionId | undefined): void => {
    if (sessionId === undefined && get().activeStartTabId !== null) {
      return;
    }
    withSlice(get, sessionId, (slice, id) => {
      const step = travelTo(slice, get().herePlace(slice), direction);
      if (step !== null && moveSlice(set, get, id, step)) {
        get().scheduleSessionWriteBack(id);
      }
    });
  };

  return {
    registerPlaceReader: (sessionId, reader) => {
      readers.set(sessionId, reader);
      return () => {
        // Removes only this reader: the replacing surface may register before the old cleanup runs.
        if (readers.get(sessionId) === reader) {
          readers.delete(sessionId);
        }
      };
    },

    herePlace: (slice) => placeOf(slice, readers.get(slice.id)?.() ?? null),

    goBack: (sessionId) => go("back", sessionId),

    goForward: (sessionId) => go("forward", sessionId),
  };
};

function selectHistory(state: ReviewState): History {
  if (state.activeStartTabId !== null) {
    return NO_HISTORY;
  }
  return selectActiveSlice(state)?.history ?? NO_HISTORY;
}

export function selectCanTravel(state: ReviewState, direction: HistoryDirection): boolean {
  return canTravel(selectHistory(state), direction);
}
