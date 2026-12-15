import { create, type StoreApi, type UseBoundStore } from "zustand";
import type { EditorOpenFailure, EditorOpenRequest } from "../../../shared/editor-ipc";

type EditorState = {
  failure: EditorOpenFailure | null;
  open: (request: EditorOpenRequest) => Promise<void>;
  clearFailure: () => void;
};

export type EditorStore = UseBoundStore<StoreApi<EditorState>>;

export function createEditorStore(): EditorStore {
  return create<EditorState>((set) => ({
    failure: null,
    open: async (request) => {
      const bridge = window.reviewer;
      if (!bridge) {
        return;
      }
      const response = await bridge.openInEditor(request);
      set({ failure: response.ok ? null : response.failure });
    },
    clearFailure: () => set({ failure: null }),
  }));
}

export const useEditorStore: EditorStore = createEditorStore();
