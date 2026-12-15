import type { StateCreator } from "zustand";
import { resolveAnchor } from "../../../../shared/diff/anchor";
import { filesByAnchorPath } from "../../../../shared/diff/patch";
import { discardWithNote, isDiscarded, withDiscard } from "../../../../shared/comment-discard";
import { stepLayer as stepLayerId } from "../../../../shared/layers";
import type { ReferenceSpan } from "../../../../shared/markdown";
import type { SessionId } from "../../../../shared/session";
import {
  indexOfComment,
  navigableEntries,
  orderedComments,
} from "../../lib/diff/comment-navigation";
import { withCollapsed } from "../../lib/read-progress";
import { nextOpenFinding, stepInOrder, summaryOrder } from "../../lib/summary";
import { soloedDiff } from "../../lib/soloed-diff";
import { samePendingScroll, type DocPage, type PendingScroll } from "../../lib/scroll";
import {
  commentFocus,
  fileFocus,
  isDocument,
  listsFindings,
  lineFocus,
  moveSlice,
  withWrite,
  navigate,
  rowFocus,
  setSlice,
  sliceSolo,
  toDiff,
  toPage,
  withSlice,
  type Getter,
  type NavigationKind,
  type SessionSlice,
  type Setter,
  type Destination,
  type SliceWrite,
} from "./slice";
import type { ReviewState } from "./state";

export type WalkthroughSlice = {
  setActiveLayer: (layerId: string | null, sessionId?: SessionId) => void;
  openPage: (page: DocPage, sessionId?: SessionId) => void;
  closePage: (sessionId?: SessionId) => void;
  stepLayer: (direction: 1 | -1, sessionId?: SessionId) => void;
  focusComment: (commentId: string, sessionId?: SessionId) => void;
  stepComment: (direction: 1 | -1, sessionId?: SessionId) => void;
  openLayerFile: (layerId: string, path: string, sessionId?: SessionId) => void;
  openLayerComment: (layerId: string, commentId: string, sessionId?: SessionId) => void;
  setDocTop: (page: DocPage, top: number, sessionId?: SessionId) => void;
  toggleFinding: (commentId: string, sessionId?: SessionId) => void;
  focusFinding: (commentId: string | null, sessionId?: SessionId) => void;
  stepFinding: (direction: 1 | -1, sessionId?: SessionId) => void;
  discardFinding: (commentId: string, note: string | null, sessionId?: SessionId) => void;
  clearActiveComment: (sessionId?: SessionId) => void;
  focusReference: (path: string, span: ReferenceSpan | null, sessionId?: SessionId) => void;
  scrollServed: (pending: PendingScroll, sessionId?: SessionId) => void;
};

function commentJump(
  slice: SessionSlice,
  commentId: string,
  layerId: string | null = slice.activeLayerId,
): { layerId: string | null; focus: SliceWrite } | null {
  const comment = slice.comments.find((candidate) => candidate.id === commentId);
  if (comment === undefined) {
    return null;
  }
  const hostPath =
    slice.diff.phase === "loaded"
      ? (filesByAnchorPath(slice.diff.files).get(comment.file)?.path ?? comment.file)
      : comment.file;
  const clearsSolo =
    layerId !== null &&
    slice.diff.phase === "loaded" &&
    !soloedDiff(slice.diff.files, slice.layers, layerId).files.some(
      (file) => file.path === hostPath,
    );
  const collapsedFiles = withCollapsed(slice.collapsedFiles, [hostPath], false);
  return {
    layerId: clearsSolo ? null : layerId,
    focus: {
      ...commentFocus(commentId),
      selectedFilePath: hostPath,
      ...(collapsedFiles === slice.collapsedFiles ? {} : { collapsedFiles }),
    },
  };
}

type CommentGo = { sessionId: SessionId | undefined; commentId: string; kind: NavigationKind };

function goToComment(set: Setter, get: Getter, { sessionId, commentId, kind }: CommentGo): void {
  withSlice(get, sessionId, (slice, id) => {
    const jump = commentJump(slice, commentId);
    if (jump === null) {
      return;
    }
    moveSlice(
      set,
      get,
      id,
      withWrite(navigate(slice, get().herePlace(slice), toDiff(jump.layerId), kind), jump.focus),
    );
    get().scheduleSessionWriteBack(id);
  });
}

export const createWalkthroughSlice: StateCreator<ReviewState, [], [], WalkthroughSlice> = (
  set,
  get,
) => ({
  setActiveLayer: (layerId, sessionId) => {
    withSlice(get, sessionId, (slice, id) => {
      if (slice.activeLayerId === layerId && !isDocument(slice.surface)) {
        return;
      }
      moveSlice(set, get, id, navigate(slice, get().herePlace(slice), toDiff(layerId), "jump"));
    });
  },

  openPage: (page, sessionId) => {
    withSlice(get, sessionId, (slice, id) => {
      if (slice.overview === null || slice.surface === page) {
        return;
      }
      moveSlice(set, get, id, navigate(slice, get().herePlace(slice), toPage(page), "jump"));
    });
  },

  closePage: (sessionId) => {
    withSlice(get, sessionId, (slice, id) => {
      if (!isDocument(slice.surface)) {
        return;
      }
      moveSlice(set, get, id, navigate(slice, get().herePlace(slice), toDiff(null), "jump"));
    });
  },

  stepLayer: (direction, sessionId) => {
    withSlice(get, sessionId, (slice, id) => {
      const layers = sliceSolo(slice).layers;
      const walk = (to: Destination): void => {
        moveSlice(set, get, id, navigate(slice, get().herePlace(slice), to, "walk"));
      };
      if (isDocument(slice.surface)) {
        const first = direction === 1 ? (layers[0]?.id ?? null) : null;
        if (first !== null) {
          walk(toDiff(first));
        }
        return;
      }
      if (
        direction === -1 &&
        slice.overview !== null &&
        slice.activeLayerId !== null &&
        layers[0]?.id === slice.activeLayerId
      ) {
        walk(toPage("guide"));
        return;
      }
      const next = stepLayerId(layers, slice.activeLayerId, direction);
      if (next === null || next === slice.activeLayerId) {
        return;
      }
      walk(toDiff(next));
    });
  },

  focusComment: (commentId, sessionId) => {
    goToComment(set, get, { sessionId, commentId, kind: "jump" });
  },

  openLayerFile: (layerId, path, sessionId) => {
    withSlice(get, sessionId, (slice, id) => {
      moveSlice(
        set,
        get,
        id,
        withWrite(navigate(slice, get().herePlace(slice), toDiff(layerId), "jump"), {
          selectedFilePath: path,
          ...fileFocus(path),
        }),
      );
      get().scheduleSessionWriteBack(id);
    });
  },

  openLayerComment: (layerId, commentId, sessionId) => {
    withSlice(get, sessionId, (slice, id) => {
      const jump = commentJump(slice, commentId, layerId);
      const to = toDiff(jump === null ? layerId : jump.layerId);
      moveSlice(
        set,
        get,
        id,
        withWrite(navigate(slice, get().herePlace(slice), to, "jump"), jump?.focus),
      );
      if (jump !== null) {
        get().scheduleSessionWriteBack(id);
      }
    });
  },

  setDocTop: (page, top, sessionId) => {
    if (!Number.isFinite(top)) {
      return;
    }
    withSlice(get, sessionId, (slice, id) => {
      setSlice(set, get, id, {
        docTops: { ...slice.docTops, [page]: Math.max(0, top) },
        docReturn: slice.docReturn?.page === page ? null : slice.docReturn,
      });
    });
  },

  toggleFinding: (commentId, sessionId) => {
    withSlice(get, sessionId, (slice, id) => {
      const openFindings = new Set(slice.openFindings);
      if (!openFindings.delete(commentId)) {
        openFindings.add(commentId);
      }
      setSlice(set, get, id, { openFindings });
    });
  },

  focusFinding: (commentId, sessionId) => {
    withSlice(get, sessionId, (slice, id) => {
      if (!listsFindings(slice.surface)) {
        return;
      }
      setSlice(set, get, id, rowFocus(commentId));
    });
  },

  stepFinding: (direction, sessionId) => {
    withSlice(get, sessionId, (slice, id) => {
      if (!listsFindings(slice.surface)) {
        return;
      }
      const order = summaryOrder(summaryEntries(slice), slice.discards);
      const next = stepInOrder(order, slice.activeCommentId, direction);
      if (next !== null) {
        setSlice(set, get, id, rowFocus(next));
      }
    });
  },

  discardFinding: (commentId, note, sessionId) => {
    withSlice(get, sessionId, (slice, id) => {
      const comment = slice.comments.find((candidate) => candidate.id === commentId);
      if (comment === undefined) {
        return;
      }
      const wasKept = !isDiscarded(slice.discards, comment);
      const discard = discardWithNote(note);
      const order = summaryOrder(summaryEntries(slice), slice.discards);
      get().setCommentDiscard(commentId, discard, id);
      if (!wasKept || slice.activeCommentId !== commentId || !listsFindings(slice.surface)) {
        return;
      }
      const after = withDiscard(slice.discards, comment, discard);
      const byId = new Map(slice.comments.map((candidate) => [candidate.id, candidate]));
      const next = nextOpenFinding(
        order,
        (candidate) => {
          const found = byId.get(candidate);
          return found !== undefined && !isDiscarded(after, found);
        },
        commentId,
      );
      const openFindings = new Set(slice.openFindings);
      if (openFindings.delete(commentId) && next !== null) {
        openFindings.add(next);
      }
      setSlice(set, get, id, { ...rowFocus(next), openFindings });
    });
  },

  stepComment: (direction, sessionId) => {
    withSlice(get, sessionId, (slice, id) => {
      if (slice.diff.phase !== "loaded") {
        return;
      }
      const frozen = slice.reviewDiff?.kind === "frozenPatch";
      const visible = sliceSolo(slice).files;
      const entries = navigableEntries(orderedComments(visible, slice.comments, frozen));
      if (entries.length === 0) {
        return;
      }
      const current =
        slice.activeCommentId === null ? -1 : indexOfComment(entries, slice.activeCommentId);
      const start = direction === 1 ? 0 : entries.length - 1;
      const nextIndex =
        current === -1 ? start : (current + direction + entries.length) % entries.length;
      const next = entries[nextIndex];
      if (next !== undefined) {
        goToComment(set, get, { sessionId: id, commentId: next.comment.id, kind: "walk" });
      }
    });
  },

  clearActiveComment: (sessionId) => {
    withSlice(get, sessionId, (_slice, id) => setSlice(set, get, id, commentFocus(null)));
  },

  focusReference: (path, span, sessionId) => {
    withSlice(get, sessionId, (slice, id) => {
      if (span === null) {
        get().selectFile(path, id);
        return;
      }
      const file =
        slice.diff.phase === "loaded"
          ? (slice.diff.files.find((candidate) => candidate.path === path) ?? null)
          : null;
      const frozen = slice.reviewDiff?.kind === "frozenPatch";
      const anchor = { file: path, ...span };
      const resolution =
        frozen && file !== null
          ? resolveAnchor(anchor, { kind: "frozen" })
          : resolveAnchor(anchor, { kind: "derived", file: file?.fileDiff ?? null });
      if (resolution.status === "outdated") {
        get().selectFile(path, id);
        return;
      }
      const collapsedFiles = withCollapsed(slice.collapsedFiles, [path], false);
      const to = toDiff(slice.activeLayerId);
      moveSlice(
        set,
        get,
        id,
        withWrite(navigate(slice, get().herePlace(slice), to, "jump"), {
          ...lineFocus({ path, line: resolution.line, side: span.side }),
          selectedFilePath: path,
          ...(collapsedFiles === slice.collapsedFiles ? {} : { collapsedFiles }),
        }),
      );
      get().scheduleSessionWriteBack(id);
    });
  },

  scrollServed: (pending, sessionId) => {
    withSlice(get, sessionId, (slice, id) => {
      if (slice.pendingScroll === null || !samePendingScroll(slice.pendingScroll, pending)) {
        return;
      }
      setSlice(set, get, id, { pendingScroll: null });
    });
  },
});

function summaryEntries(slice: SessionSlice): ReturnType<typeof orderedComments> {
  const frozen = slice.reviewDiff?.kind === "frozenPatch";
  const files = slice.diff.phase === "loaded" ? slice.diff.files : [];
  return orderedComments(files, slice.comments, frozen);
}
