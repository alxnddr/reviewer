import type { StateCreator } from "zustand";
import { Comment, type CommentProse, type ReviewAnchor } from "../../../../shared/review";
import type { SessionId } from "../../../../shared/session";
import { hasPostable } from "../../../../shared/postable-comment";
import { commentFocus, setSlice, withSlice } from "./slice";
import type { ReviewState } from "./state";

export type CurationSlice = {
  addComment: (anchor: ReviewAnchor, body: string, sessionId?: SessionId) => void;
  editComment: (
    commentId: string,
    field: CommentProse,
    text: string,
    sessionId?: SessionId,
  ) => void;
  discardComment: (commentId: string, sessionId?: SessionId) => void;
};

function withProse(comment: Comment, field: CommentProse, text: string): Comment | null {
  // A switch, not `{ [field]: text }`: a computed key over a union widens to any field.
  switch (field) {
    case "body":
      return text === "" ? null : { ...comment, body: text };
    case "postable": {
      if (!hasPostable(comment)) {
        return null;
      }
      if (text !== "") {
        return { ...comment, postable: text };
      }
      const removed: Comment = { ...comment };
      delete removed.postable;
      return removed;
    }
  }
}

export const createCurationSlice: StateCreator<ReviewState, [], [], CurationSlice> = (set, get) => {
  return {
    addComment: (anchor, body, sessionId) => {
      withSlice(get, sessionId, (slice, id) => {
        const trimmed = body.trim();
        if (trimmed === "") {
          return;
        }
        // A malformed anchor must never become state a write-back cannot persist.
        const parsed = Comment.safeParse({
          ...anchor,
          body: trimmed,
          id: crypto.randomUUID(),
        });
        if (!parsed.success) {
          return;
        }
        setSlice(set, get, id, { comments: [...slice.comments, parsed.data] });
        get().scheduleSessionWriteBack(id);
      });
    },

    editComment: (commentId, field, text, sessionId) => {
      withSlice(get, sessionId, (slice, id) => {
        const target = slice.comments.find((comment) => comment.id === commentId);
        const edited = target === undefined ? null : withProse(target, field, text.trim());
        if (edited === null) {
          return;
        }
        setSlice(set, get, id, {
          comments: slice.comments.map((comment) => (comment.id === commentId ? edited : comment)),
        });
        get().scheduleSessionWriteBack(id);
      });
    },

    discardComment: (commentId, sessionId) => {
      withSlice(get, sessionId, (slice, id) => {
        const remaining = slice.comments.filter((comment) => comment.id !== commentId);
        if (remaining.length === slice.comments.length) {
          return;
        }
        setSlice(set, get, id, {
          comments: remaining,
          ...(slice.activeCommentId === commentId ? commentFocus(null) : {}),
        });
        get().scheduleSessionWriteBack(id);
      });
    },
  };
};
