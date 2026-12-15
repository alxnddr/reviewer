import { create } from "zustand";
import { createBootSlice } from "./review/boot";
import { createCurationSlice } from "./review/curation";
import { createHistorySlice } from "./review/history";
import { createOpenSlice } from "./review/open";
import { createPickerSlice } from "./review/picker";
import { createPostingSlice } from "./review/posting";
import { createProgressSlice } from "./review/progress";
import type { ReviewState } from "./review/state";
import { createTabsSlice } from "./review/tabs";
import { createWalkthroughSlice } from "./review/walkthrough";
import { createWriteBackSlice } from "./review/write-back";

export function createReviewStore() {
  return create<ReviewState>()((...a) => ({
    ...createBootSlice(...a),
    ...createTabsSlice(...a),
    ...createOpenSlice(...a),
    ...createPickerSlice(...a),
    ...createProgressSlice(...a),
    ...createCurationSlice(...a),
    ...createWalkthroughSlice(...a),
    ...createHistorySlice(...a),
    ...createPostingSlice(...a),
    ...createWriteBackSlice(...a),
  }));
}

export const useReviewStore = createReviewStore();

export type ReviewStore = ReturnType<typeof createReviewStore>;

export type { BootPhase } from "./review/boot";
export type { PromptCopy } from "./review/curation";
export { selectCanTravel, type PlaceReader } from "./review/history";
export {
  selectActiveSlice,
  selectSoloedDiff,
  type SessionSlice,
  type SessionsView,
} from "./review/slice";
export { createSessionSlice } from "./review/slice-factory";
export type { ReviewState } from "./review/state";
export { activeTabStop, sameTabStop, type StartTabId, type TabStop } from "./review/tab-strip";
export { WRITE_BACK_DEBOUNCE_MS } from "./review/write-back";
