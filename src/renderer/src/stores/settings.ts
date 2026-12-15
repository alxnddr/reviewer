import { create, type StoreApi, type UseBoundStore } from "zustand";
import {
  mergeSettings,
  resolveSettings,
  type ResolvedSettings,
  type Settings,
  type SettingsPatch,
} from "../../../shared/settings";
import { applySettings, systemPrefersDark } from "../lib/apply-settings";
import { SETTING_GROUPS, type SettingGroupId } from "../lib/settings-catalog";

type SettingsState = {
  settings: Settings | null;
  resolved: ResolvedSettings;
  systemDark: boolean;
  dialogOpen: boolean;
  dialogSection: SettingGroupId;
  init: () => Promise<void>;
  update: (patch: SettingsPatch) => Promise<void>;
  openDialog: (section?: SettingGroupId) => void;
  closeDialog: () => void;
  toggleDialog: () => void;
  setDialogSection: (section: SettingGroupId) => void;
};

export type SettingsStore = UseBoundStore<StoreApi<SettingsState>>;

type SettingsStoreEnv = {
  apply: (next: ResolvedSettings, previous: ResolvedSettings | null) => void;
  systemPrefersDark: () => boolean;
};

export function createSettingsStore(env: SettingsStoreEnv): SettingsStore {
  return create<SettingsState>((set, get) => ({
    settings: null,
    resolved: resolveSettings({}, { systemDark: false }),
    systemDark: false,
    dialogOpen: false,
    dialogSection: SETTING_GROUPS[0].id,

    init: async () => {
      const systemDark = env.systemPrefersDark();
      const resolved = resolveSettings(get().settings ?? {}, { systemDark });
      env.apply(resolved, null);
      set({ systemDark, resolved });

      const bridge = window.reviewer;
      if (!bridge) {
        return;
      }
      const stored = await bridge.getSettings();
      if (get().settings !== null) {
        return;
      }
      const next = resolveSettings(stored, { systemDark });
      env.apply(next, get().resolved);
      set({ settings: stored, resolved: next });
    },

    update: async (patch) => {
      const { settings, resolved, systemDark } = get();
      const next = mergeSettings(settings ?? {}, patch);
      const nextResolved = resolveSettings(next, { systemDark });
      env.apply(nextResolved, resolved);
      set({ settings: next, resolved: nextResolved });
      const bridge = window.reviewer;
      if (!bridge) {
        return;
      }
      try {
        await bridge.setSettings(next);
      } catch (error) {
        console.error("Settings could not be saved:", error);
      }
    },

    openDialog: (section = SETTING_GROUPS[0].id) =>
      set({ dialogOpen: true, dialogSection: section }),
    closeDialog: () => set({ dialogOpen: false }),
    toggleDialog: () =>
      set((state) =>
        state.dialogOpen
          ? { dialogOpen: false }
          : { dialogOpen: true, dialogSection: SETTING_GROUPS[0].id },
      ),
    setDialogSection: (section) => set({ dialogSection: section }),
  }));
}

export const useSettingsStore: SettingsStore = createSettingsStore({
  apply: applySettings,
  systemPrefersDark,
});
