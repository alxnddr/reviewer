import type { StateCreator } from "zustand";
import { Comment, type CommentProse, type ReviewAnchor } from "../../../../shared/review";
import type { SessionId } from "../../../../shared/session";
import { commentsToPrompt, promptCommentsFrom } from "../../lib/comments-prompt";
import { commentToPrompt, type PromptComment } from "../../../../shared/comment-prompt";
import { isDiscarded } from "../../../../shared/comment-discard";
import { hasPostable } from "../../../../shared/postable-comment";
import { commentFocus, setSlice, withSlice, type SessionSlice } from "./slice";
import type { ReviewState } from "./state";

type PromptCopy =
  | { scope: "comment"; commentId: string; nonce: number }
  | { scope: "all"; nonce: number };

export type CurationSlice = {
  promptCopy: PromptCopy | null;
  addComment: (anchor: ReviewAnchor, body: string, sessionId?: SessionId) => void;
  editComment: (
    commentId: string,
    field: CommentProse,
    text: string,
    sessionId?: SessionId,
  ) => void;
  discardComment: (commentId: string, sessionId?: SessionId) => void;
  copyCommentPrompt: (commentId: string, sessionId?: SessionId) => Promise<boolean>;
  copyActiveCommentPrompt: (sessionId?: SessionId) => Promise<boolean>;
  copyAllCommentsPrompt: (
    options?: { includeDiscarded?: boolean },
    sessionId?: SessionId,
  ) => Promise<boolean>;
};

function promptCommentsOf(slice: SessionSlice, comments: readonly Comment[]): PromptComment[] {
  const files = slice.diff.phase === "loaded" ? slice.diff.files : [];
  return promptCommentsFrom(
    comments,
    files,
    slice.reviewDiff?.kind === "frozenPatch",
    slice.discards,
  );
}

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

async function writeClipboard(text: string): Promise<boolean> {
  try {
    const clipboard = globalThis.navigator?.clipboard;
    if (clipboard === undefined) {
      return false;
    }
    await clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

export const createCurationSlice: StateCreator<ReviewState, [], [], CurationSlice> = (set, get) => {
  let promptCopySequence = 0;

  return {
    promptCopy: null,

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

    copyCommentPrompt: async (commentId, sessionId) => {
      const copied = await withSlice(get, sessionId, async (slice) => {
        const comment = slice.comments.find((candidate) => candidate.id === commentId);
        if (comment === undefined) {
          return false;
        }
        const [projected] = promptCommentsOf(slice, [comment]);
        if (projected === undefined || !(await writeClipboard(commentToPrompt(projected)))) {
          return false;
        }
        promptCopySequence += 1;
        set({ promptCopy: { scope: "comment", commentId, nonce: promptCopySequence } });
        return true;
      });
      return copied ?? false;
    },

    copyActiveCommentPrompt: async (sessionId) => {
      const copied = await withSlice(get, sessionId, async (slice, id) =>
        slice.activeCommentId === null
          ? false
          : await get().copyCommentPrompt(slice.activeCommentId, id),
      );
      return copied ?? false;
    },

    copyAllCommentsPrompt: async (options, sessionId) => {
      const copied = await withSlice(get, sessionId, async (slice) => {
        if (slice.comments.length === 0) {
          return false;
        }
        if (
          options?.includeDiscarded !== true &&
          slice.comments.every((comment) => isDiscarded(slice.discards, comment))
        ) {
          return false;
        }
        const text = commentsToPrompt({
          repo: slice.repo,
          refs:
            slice.reviewOrigin === null
              ? null
              : { base: slice.reviewOrigin.base, head: slice.reviewOrigin.head },
          overview: slice.overview,
          layers: slice.layers,
          comments: promptCommentsOf(slice, slice.comments),
          includeDiscarded: options?.includeDiscarded ?? false,
        });
        if (!(await writeClipboard(text))) {
          return false;
        }
        promptCopySequence += 1;
        set({ promptCopy: { scope: "all", nonce: promptCopySequence } });
        return true;
      });
      return copied ?? false;
    },
  };
};
