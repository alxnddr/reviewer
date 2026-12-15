import { create } from "zustand";

// The one Undo the window offers after an archive: the start screen and the reviews picker each
// archive rows, and each draws the offer where it can be seen (`components/Archive.tsx`). Its own
// store because both surfaces show the same offer; it reads no other store, and what undoing does
// is handed in by whoever archived.

/** How long an Undo stays offered. */
export const UNDO_MS = 6000;

/** The latest archive that can be undone: the title of what went, and how to bring it back. */
export type UndoOffer = { id: number; title: string; undo: () => void };

type ArchiveUndoState = {
  offer: UndoOffer | null;
  /** Offer to undo the archive of `title`; replaces any earlier offer. */
  offerUndo: (title: string, undo: () => void) => void;
  /** Take offer `id` away, if it is still the one offered. */
  dismiss: (id: number) => void;
};

let offers = 0;

export const useArchiveUndoStore = create<ArchiveUndoState>((set, get) => ({
  offer: null,
  offerUndo: (title, undo) => {
    offers += 1;
    const id = offers;
    set({ offer: { id, title, undo } });
    // The clock is the store's, not a surface's: one closed mid-offer must not keep it for later.
    setTimeout(() => get().dismiss(id), UNDO_MS);
  },
  dismiss: (id) => {
    if (get().offer?.id === id) {
      set({ offer: null });
    }
  },
}));
