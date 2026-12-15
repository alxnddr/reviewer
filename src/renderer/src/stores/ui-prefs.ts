import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

export type DiffStyle = "split" | "unified";

function isDiffStyle(value: unknown): value is DiffStyle {
  return value === "split" || value === "unified";
}

function isBoolean(value: unknown): value is boolean {
  return typeof value === "boolean";
}

export const UI_PREFS_STORAGE_KEY = "reviewer:ui";

type UiPrefs = {
  diffStyle: DiffStyle;
  setDiffStyle: (style: DiffStyle) => void;
  railCollapsed: boolean;
  setRailCollapsed: (collapsed: boolean) => void;
  toggleRail: () => void;
};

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
    }),
    {
      name: UI_PREFS_STORAGE_KEY,
      storage: createJSONStorage(() => localStorage),
      partialize: (state) => ({ diffStyle: state.diffStyle, railCollapsed: state.railCollapsed }),
      merge: (persisted, current) => {
        const stored = (persisted ?? {}) as { diffStyle?: unknown; railCollapsed?: unknown };
        return {
          ...current,
          ...(isDiffStyle(stored.diffStyle) ? { diffStyle: stored.diffStyle } : {}),
          ...(isBoolean(stored.railCollapsed) ? { railCollapsed: stored.railCollapsed } : {}),
        };
      },
    },
  ),
);
