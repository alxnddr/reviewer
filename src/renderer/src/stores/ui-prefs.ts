import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

export type DiffStyle = "split" | "unified";

function isDiffStyle(value: unknown): value is DiffStyle {
  return value === "split" || value === "unified";
}

export const UI_PREFS_STORAGE_KEY = "reviewer:ui";

type UiPrefs = {
  diffStyle: DiffStyle;
  setDiffStyle: (style: DiffStyle) => void;
  railCollapsed: boolean;
  setRailCollapsed: (collapsed: boolean) => void;
  toggleRail: () => void;
  commentsCollapsed: boolean;
  setCommentsCollapsed: (collapsed: boolean) => void;
  toggleComments: () => void;
};

// Curried create<T>()(…): with middleware the single call cannot infer the mutators.
export const useUiPrefsStore = create<UiPrefs>()(
  persist(
    (set) => ({
      diffStyle: "split",
      setDiffStyle: (style) => {
        set({ diffStyle: style });
      },
      railCollapsed: false,
      setRailCollapsed: (collapsed) => {
        set({ railCollapsed: collapsed });
      },
      toggleRail: () => {
        set((state) => ({ railCollapsed: !state.railCollapsed }));
      },
      commentsCollapsed: false,
      setCommentsCollapsed: (collapsed) => {
        set({ commentsCollapsed: collapsed });
      },
      toggleComments: () => {
        set((state) => ({ commentsCollapsed: !state.commentsCollapsed }));
      },
    }),
    {
      name: UI_PREFS_STORAGE_KEY,
      storage: createJSONStorage(() => localStorage),
      partialize: (state) => ({
        diffStyle: state.diffStyle,
        railCollapsed: state.railCollapsed,
        commentsCollapsed: state.commentsCollapsed,
      }),
      // Salvaged per key: one unreadable value must not cost the other its stored choice.
      merge: (persisted, current) => {
        const stored = (persisted ?? {}) as {
          diffStyle?: unknown;
          railCollapsed?: unknown;
          commentsCollapsed?: unknown;
        };
        return {
          ...current,
          ...(isDiffStyle(stored.diffStyle) ? { diffStyle: stored.diffStyle } : {}),
          ...(typeof stored.railCollapsed === "boolean"
            ? { railCollapsed: stored.railCollapsed }
            : {}),
          ...(typeof stored.commentsCollapsed === "boolean"
            ? { commentsCollapsed: stored.commentsCollapsed }
            : {}),
        };
      },
    },
  ),
);
