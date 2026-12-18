import { create } from "zustand";
import type { ReviewSubmission } from "../../../shared/github-posting";
import type { SessionId } from "../../../shared/session";

type SubmitDraft = { sessionId: SessionId; submitAs: ReviewSubmission; summary: string };

type PostSheetState = {
  // Names its session, not the active tab: ⌘1…9 fire under the modal.
  openFor: SessionId | null;
  draft: SubmitDraft | null;
  open: (sessionId: SessionId) => void;
  close: () => void;
  editDraft: (change: Partial<Pick<SubmitDraft, "submitAs" | "summary">>) => void;
  dropDraft: (sessionId: SessionId) => void;
};

export function draftFor(draft: SubmitDraft | null, sessionId: SessionId): SubmitDraft {
  return draft?.sessionId === sessionId ? draft : { sessionId, submitAs: "comment", summary: "" };
}

export const usePostSheetStore = create<PostSheetState>()((set, get) => ({
  openFor: null,
  draft: null,
  open: (sessionId) => {
    set({ openFor: sessionId });
  },
  close: () => {
    set({ openFor: null });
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
