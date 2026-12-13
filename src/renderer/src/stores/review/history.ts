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

// Back and forward, per tab (`lib/history.ts` holds the model and why it replaced the overview's
// trip). Every other navigation action in the store *records* a step, through `slice.ts`'s
// `navigate`; this slice is the one that moves along the record, and the one that knows where the
// reader is standing.
//
// That second job is why it is a slice and not two more helpers in `slice.ts`. A history entry
// carries the place being left *with its scroll position*, and the store cannot see a scroll
// position: the overview's scroller and the diff's CodeView are the surfaces' own. So each
// mounted surface registers a reader of its live position here (`registerPlaceReader`), and a
// move asks it (`herePlace`) in the instant before the write that unmounts the surface. The
// readers are mutable things that are not state — a map of closures into the DOM — so they live
// in this slice's closure, one per store instance, like `write-back.ts`'s debouncers, and never
// in `sessions`, where a registration would be a render.

/** A mounted surface's answer to "where are you?" — called synchronously, at the moment of a move. */
export type PlaceReader = () => LivePosition;

export type HistorySlice = {
  /** A surface announcing that it can say where it is, for the session it was mounted for.
   * Answers the unregister to call on unmount, which removes only this reader: the surface
   * replacing it may already have registered by the time the old one's cleanup runs. */
  registerPlaceReader: (sessionId: SessionId, reader: PlaceReader) => () => void;
  /** Where the reader stands in this session right now, scroll included — what `navigate`
   * pushes. Read from the slice it is handed plus the surface's live reader, if one is mounted
   * for it; without one, the best the slice alone knows (`placeOf`). */
  herePlace: (slice: SessionSlice) => Place;
  /** Back: the place the reader last left, restored as they left it. A no-op with nowhere to go,
   * and on a start tab — which has no history, even when a review tab sits behind it. */
  goBack: (sessionId?: SessionId) => void;
  /** Forward: undo a Back. Truncated by any new step, as in a browser. */
  goForward: (sessionId?: SessionId) => void;
};

export const createHistorySlice: StateCreator<ReviewState, [], [], HistorySlice> = (set, get) => {
  const readers = new Map<SessionId, PlaceReader>();

  const go = (direction: HistoryDirection, sessionId: SessionId | undefined): void => {
    // A start tab focused over a review leaves `activeSessionId` on the review, so "the session
    // on screen" has to be asked of the tabs, not defaulted from it.
    if (sessionId === undefined && get().activeStartTabId !== null) {
      return;
    }
    withSlice(get, sessionId, (slice, id) => {
      const step = travelTo(slice, get().herePlace(slice), direction);
      if (step !== null && moveSlice(set, get, id, step)) {
        // The focused file is a persisted input, and a return to the diff restores it.
        get().scheduleSessionWriteBack(id);
      }
    });
  };

  return {
    registerPlaceReader: (sessionId, reader) => {
      readers.set(sessionId, reader);
      return () => {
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

/** The tab on screen's history, for the title bar's buttons: none on a start tab or with nothing
 * open, which is what disables both. */
export function selectHistory(state: ReviewState): History {
  if (state.activeStartTabId !== null) {
    return NO_HISTORY;
  }
  return selectActiveSlice(state)?.history ?? NO_HISTORY;
}

/** Whether the tab on screen can go that way — one boolean per button, so a step that leaves the
 * answer as it was re-renders neither. */
export function selectCanTravel(state: ReviewState, direction: HistoryDirection): boolean {
  return canTravel(selectHistory(state), direction);
}
