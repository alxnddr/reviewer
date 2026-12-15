import { create } from "zustand";
import type { ReviewSubmission } from "../../../shared/github-posting";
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

/** What the sheet shows: the comments to post, or the panel that submits the review. */
export type SheetPanel = "comments" | "submit";

/** The submit panel's choices for one review, kept while the window is open so that closing the
 * sheet by accident does not lose a summary. */
export type SubmitDraft = { sessionId: SessionId; submitAs: ReviewSubmission; summary: string };

type PostSheetState = {
  /** The review the sheet is open for, or null while it is closed. */
  openFor: SessionId | null;
  panel: SheetPanel;
  draft: SubmitDraft | null;
  open: (sessionId: SessionId, panel?: SheetPanel) => void;
  close: () => void;
  show: (panel: SheetPanel) => void;
  /** Change the open review's draft. */
  editDraft: (change: Partial<Pick<SubmitDraft, "submitAs" | "summary">>) => void;
  /** Forget a review's draft, once it has been submitted. */
  dropDraft: (sessionId: SessionId) => void;
};

/** The draft for `sessionId`: the one kept, or a comment with no summary. */
export function draftFor(draft: SubmitDraft | null, sessionId: SessionId): SubmitDraft {
  return draft?.sessionId === sessionId ? draft : { sessionId, submitAs: "comment", summary: "" };
}

export const usePostSheetStore = create<PostSheetState>()((set, get) => ({
  openFor: null,
  panel: "comments",
  draft: null,
  open: (sessionId, panel = "comments") => {
    set({ openFor: sessionId, panel });
  },
  close: () => {
    set({ openFor: null });
  },
  show: (panel) => {
    set({ panel });
  },
  editDraft: (change) => {
    const { openFor, draft } = get();
    if (openFor !== null) {
      set({ draft: { ...draftFor(draft, openFor), ...change } });
    }
  },
  dropDraft: (sessionId) => {
    if (get().draft?.sessionId === sessionId) {
      set({ draft: null });
    }
  },
}));
