import { create } from "zustand";

const UNDO_MS = 6000;

type UndoOffer = { id: number; title: string; undo: () => void };

type ArchiveUndoState = {
  offer: UndoOffer | null;
  offerUndo: (title: string, undo: () => void) => void;
  dismiss: (id: number) => void;
};

let offers = 0;

export const useArchiveUndoStore = create<ArchiveUndoState>((set, get) => ({
  offer: null,
  offerUndo: (title, undo) => {
    offers += 1;
    const id = offers;
    set({ offer: { id, title, undo } });
    // The store owns the timer so a surface closed mid-offer can't keep it.
    setTimeout(() => get().dismiss(id), UNDO_MS);
  },
  dismiss: (id) => {
    if (get().offer?.id === id) {
      set({ offer: null });
    }
  },
}));
