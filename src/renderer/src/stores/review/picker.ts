import type { StateCreator } from "zustand";
import type { BranchName } from "../../../../shared/git";
import type { SessionId } from "../../../../shared/session";
import {
  brushReducer,
  isFullBrush,
  reviewFullBrush,
  selectionFromBrush,
  type BrushAction,
} from "../../lib/selection";
import { reloadLog, runDiffLoad } from "./effects";
import { setSlice, withSlice } from "./slice";
import type { ReviewState } from "./state";

export type PickerSlice = {
  previewBrush: (action: BrushAction, sessionId?: SessionId) => void;
  commitBrush: (sessionId?: SessionId) => void;
  applyBrush: (action: BrushAction, sessionId?: SessionId) => void;
  resetReviewSubrange: (sessionId?: SessionId) => void;
  setHead: (branch: BranchName, sessionId?: SessionId) => void;
  setBase: (branch: BranchName | null, sessionId?: SessionId) => void;
  swapBranches: (sessionId?: SessionId) => void;
};

export const createPickerSlice: StateCreator<ReviewState, [], [], PickerSlice> = (set, get) => ({
  previewBrush: (action, sessionId) => {
    withSlice(get, sessionId, (slice, id) => {
      if (slice.log?.phase !== "loaded") {
        return;
      }
      const next = brushReducer(slice.brush, action, slice.log.entries.length);
      if (next !== slice.brush) {
        setSlice(set, get, id, { brush: next });
      }
    });
  },

  commitBrush: (sessionId) => {
    withSlice(get, sessionId, (slice, id) => {
      if (slice.reviewOrigin !== null) {
        const entries = slice.log?.phase === "loaded" ? slice.log.entries : [];
        const subrange =
          slice.brush === null || isFullBrush(entries, slice.brush)
            ? null
            : selectionFromBrush(entries, slice.brush);
        setSlice(set, get, id, { reviewSubrange: subrange });
      }
      get().scheduleSessionWriteBack(id);
      void runDiffLoad(set, get, id);
    });
  },

  applyBrush: (action, sessionId) => {
    withSlice(get, sessionId, (slice, id) => {
      const before = slice.brush;
      get().previewBrush(action, id);
      if (get().sessions[id]?.brush !== before) {
        get().commitBrush(id);
      }
    });
  },

  resetReviewSubrange: (sessionId) => {
    withSlice(get, sessionId, (slice, id) => {
      if (slice.reviewOrigin === null) {
        return;
      }
      const entries = slice.log?.phase === "loaded" ? slice.log.entries : [];
      setSlice(set, get, id, { reviewSubrange: null, brush: reviewFullBrush(entries) });
      get().scheduleSessionWriteBack(id);
      void runDiffLoad(set, get, id);
    });
  },

  setHead: (branch, sessionId) => {
    withSlice(get, sessionId, (slice, id) => {
      if (slice.reviewOrigin !== null || slice.head === branch) {
        return;
      }
      setSlice(set, get, id, { head: branch });
      get().scheduleSessionWriteBack(id);
      void reloadLog(set, get, id);
    });
  },

  setBase: (branch, sessionId) => {
    withSlice(get, sessionId, (slice, id) => {
      if (slice.reviewOrigin !== null || slice.base === branch) {
        return;
      }
      setSlice(set, get, id, { base: branch === slice.head ? null : branch });
      get().scheduleSessionWriteBack(id);
      void reloadLog(set, get, id);
    });
  },

  swapBranches: (sessionId) => {
    withSlice(get, sessionId, (slice, id) => {
      if (slice.base === null || slice.head === null) {
        return;
      }
      setSlice(set, get, id, { base: slice.head, head: slice.base });
      get().scheduleSessionWriteBack(id);
      void reloadLog(set, get, id);
    });
  },
});
