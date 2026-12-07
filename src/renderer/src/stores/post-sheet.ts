import { create } from "zustand";
import type { SessionId } from "../../../shared/session";

// Whether the Post to GitHub sheet (`components/PostSheet.tsx`) is up, and for which review. One
// per window, never persisted, and not a slice of the review store: what is open in the window
// is not a session's state (CLAUDE.md, "What belongs to no session is not a slice" — the
// pull-request dialog's store is the precedent), and a relaunch, like any dialog, opens on none.
//
// It names the session it was opened for rather than following the active tab. The sheet's posts
// are for that review's pull request, and a tab switched under the open sheet (⌘1…⌘9 and ⌃⇥ are
// menu accelerators, which fire under a modal) must not turn its rows into another review's; the
// sheet is drawn only while that session is the one on screen.

type PostSheetState = {
  /** The review the sheet is open for, or null while it is closed. */
  openFor: SessionId | null;
  open: (sessionId: SessionId) => void;
  close: () => void;
};

export const usePostSheetStore = create<PostSheetState>()((set) => ({
  openFor: null,
  open: (sessionId) => {
    set({ openFor: sessionId });
  },
  close: () => {
    set({ openFor: null });
  },
}));
