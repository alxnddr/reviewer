import { create } from "zustand";
import type { RecentReview } from "../../../shared/review-ipc";
import { filterRecents, stepIndex } from "../lib/recent-reviews";
import { splitArchived } from "../../../shared/archive";

type RecentReviewsState = {
  open: boolean;
  phase: "idle" | "loading" | "loaded";
  dir: string | null;
  reviews: RecentReview[];
  truncated: number;
  unreadable: boolean;
  query: string;
  activeIndex: number;
  openPanel: () => void;
  close: () => void;
  refresh: () => Promise<void>;
  setQuery: (query: string) => void;
  moveCursor: (delta: number) => void;
  setCursor: (index: number) => void;
  setArchived: (path: string, archived: boolean) => Promise<void>;
};

export function visibleRecents(
  state: Pick<RecentReviewsState, "reviews" | "query">,
): readonly RecentReview[] {
  return filterRecents(splitArchived(state.reviews).shown, state.query);
}

export const useRecentReviewsStore = create<RecentReviewsState>((set, get) => ({
  open: false,
  phase: "idle",
  dir: null,
  reviews: [],
  truncated: 0,
  unreadable: false,
  query: "",
  activeIndex: -1,

  openPanel: () => {
    set({ open: true, query: "", activeIndex: -1 });
    void get().refresh();
  },

  close: () => set({ open: false }),

  refresh: async () => {
    const bridge = window.reviewer;
    if (!bridge) {
      return;
    }
    set({ phase: "loading" });
    // Never cached across openings: rvw emit writes reviews while the window runs.
    const response = await bridge.listRecentReviews();
    set((state) => ({
      phase: "loaded",
      dir: response.dir,
      reviews: response.reviews,
      truncated: response.truncated,
      unreadable: response.unreadable,
      activeIndex:
        visibleRecents({ reviews: response.reviews, query: state.query }).length > 0 ? 0 : -1,
    }));
  },

  setQuery: (query) => {
    set({ query });
    set((state) => ({ activeIndex: visibleRecents(state).length > 0 ? 0 : -1 }));
  },

  moveCursor: (delta) => {
    const state = get();
    set({ activeIndex: stepIndex(state.activeIndex, delta, visibleRecents(state).length) });
  },

  setCursor: (index) => set({ activeIndex: index }),

  setArchived: async (path, archived) => {
    const bridge = window.reviewer;
    if (!bridge) {
      return;
    }
    const was = get().reviews.find((review) => review.path === path)?.archivedAt;
    const mark = (archivedAt: string | undefined): void =>
      set((state) => {
        const reviews = state.reviews.map((review) => {
          if (review.path !== path) {
            return review;
          }
          const { archivedAt: _was, ...rest } = review;
          return archivedAt === undefined ? rest : { ...rest, archivedAt };
        });
        const shown = visibleRecents({ reviews, query: state.query }).length;
        return { reviews, activeIndex: Math.min(state.activeIndex, shown - 1) };
      });
    mark(archived ? new Date().toISOString() : undefined);
    const kept = await bridge
      .setArchived({ kind: "review", path, archived })
      .catch(() => ({ ok: false }) as const);
    if (!kept.ok) {
      mark(was);
    }
  },
}));
