import type { StateCreator } from "zustand";
import { resolveAnchor } from "../../../../shared/diff/anchor";
import { filesByAnchorPath } from "../../../../shared/diff/patch";
import { isResolved, resolutionOf, withResolution } from "../../../../shared/comment-resolution";
import { stepLayer as stepLayerId } from "../../../../shared/layers";
import type { ReferenceSpan } from "../../../../shared/markdown";
import type { CommentResolution } from "../../../../shared/review-progress";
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

// The reader's way through an authored review: the Summary it opens on and the Guide as the
// two document pages, the layer order after the Guide, and the comments inside whatever is on
// screen. Almost all of it is derived view state — `surface`, `activeLayerId`,
// `activeCommentId`, `openFindings` are absent from `persistedSession` — so these actions
// schedule no write-back and a relaunch always starts the walk over. The exceptions are
// `focusComment`, `focusReference` and the doors that solo and point (`openLayerFile`,
// `openLayerComment`), which also move the file focus, and that half persists like any other
// navigation.
//
// Every action here that moves the reader does it through `navigate` and `moveSlice`
// (`slice.ts`), which records the step history needs — the compiler holds that (`setSlice`
// cannot write a location), and `navigation.test.ts` backs it against the source. Each says
// whether it is a *jump* or a *walk* (`NavigationKind`): the doors are jumps, the in-order
// steps — the chapter chevrons, `n`/`p` — are walks.

export type WalkthroughSlice = {
  /** Solo a layer by id, or pass null to clear back to the full diff.
   * Derived view state only: no write-back, and `selection`/`selectedFilePath`/
   * `scrollTop` are left untouched — the diff the session persists never moves.
   * Always leaves a document page: choosing what the diff shows means you are done reading
   * the page. */
  setActiveLayer: (layerId: string | null, sessionId?: SessionId) => void;
  /** Open a document page — the Summary or the Guide. Clears the soloed layer so the rail has
   * exactly one selected stop, and plans where the page opens (`navigate` → `planDocReturn`): for
   * the Guide the chapter the reader is in, else where they last were on it. Going *back* to a
   * page is `goBack`, which returns to its exact position instead. A no-op on a session with no
   * overview, and on one whose page is already up. */
  openPage: (page: DocPage, sessionId?: SessionId) => void;
  /** Leave a document page for the full diff — what `O` does from the Summary and `⇧O` from the
   * Guide. A no-op on the diff. */
  closePage: (sessionId?: SessionId) => void;
  /** Walk the walkthrough: the Guide (when the review has an overview) is stop zero, then the
   * authored layer order, clamping at both ends. Stepping back off the first layer opens the
   * Guide; stepping forward from a document page enters the first layer. Snappy and additive,
   * exactly like `setActiveLayer` (no write-back, no session mutation). */
  stepLayer: (direction: 1 | -1, sessionId?: SessionId) => void;
  /** Focus a comment by id: mark it active (the card ring + the counter), ask the diff
   * surface to scroll to it, and move the file focus onto its file so the tree and j/k
   * stay in sync. The scroll is a *request* the surface consumes rather than a change it
   * watches, so it is honoured even when the click is what mounts the surface — the
   * click-from-a-document-page case, which the watch could not see (`pendingScroll`). Clears an active solo that would hide the target so its annotation is
   * actually mounted. The active id is ephemeral (no write-back); the file focus
   * persists like any other navigation. */
  focusComment: (commentId: string, sessionId?: SessionId) => void;
  /** Step the reader through the comments that have a line on the surface (placed
   * or outdated), in reading order over the currently visible (soloed) file set,
   * wrapping at both ends. A no-op when there are none. */
  stepComment: (direction: 1 | -1, sessionId?: SessionId) => void;
  /** The Guide's file row: solo the chapter and land on one of its files, as **one** write.
   * It was two calls (`setActiveLayer`, then `selectFile`), and two calls are two steps in
   * history: Back from the file would have landed on the chapter's top, a place the reader
   * never stood in, before a second Back reached the Guide. One move, one step. */
  openLayerFile: (layerId: string, path: string, sessionId?: SessionId) => void;
  /** The comment door — the Guide's chapter count, and the Summary's Open in diff — one move
   * for the same reason: solo the chapter and focus one of its findings. An id that names no
   * comment still opens the chapter. */
  openLayerComment: (layerId: string, commentId: string, sessionId?: SessionId) => void;
  /** A document page reporting where it is scrolled to. Not navigation — reading never is — so
   * it records no step, and it schedules no write-back: the position is ephemeral. It also
   * spends a `docReturn` owed to that page, which is what makes a bare remount restore this
   * position instead of replaying the request the page was last opened with. */
  setDocTop: (page: DocPage, top: number, sessionId?: SessionId) => void;
  /** Open a finding on the Summary page, or shut it. Not navigation: the reader is reading in
   * place, and an opened row is no place Back should stop at. */
  toggleFinding: (commentId: string, sessionId?: SessionId) => void;
  /** Focus a row on the Summary — a click on it, or Tab onto it — or pass null for none. Not
   * navigation, like opening one: the reader is pointing within the page, and the diff owes no
   * jump for it (`rowFocus`). A no-op off the Summary. */
  focusFinding: (commentId: string | null, sessionId?: SessionId) => void;
  /** `N` (1) and `P` (-1) on the Summary: move the focused row down or up the page's own order
   * (`summaryOrder`: by severity, diff order inside a group), stopping at both ends
   * (`stepInOrder` says why it does not wrap). The page, not the diff: the reader stays where
   * they are, so it is no step in history. A no-op off the Summary, where `stepComment` is what
   * the keys mean. */
  stepFinding: (direction: 1 | -1, sessionId?: SessionId) => void;
  /** Triage on the Summary: mark a finding, or clear it when it already carries that word. A
   * marked finding sinks to Done, so when it was the focused row the focus goes on to the next
   * unmarked one, and an open row hands its openness on with it. Not navigation. */
  markFinding: (commentId: string, resolution: CommentResolution, sessionId?: SessionId) => void;
  /** Drop the focused comment back to none — dismisses the counter and the ring. */
  clearActiveComment: (sessionId?: SessionId) => void;
  /** Go where a prose reference points — `[the caller](src/worker.ts:40-44)`, and the
   * bare-path form beside it. With no span this *is* `selectFile` and delegates to it: one
   * behaviour, one owner. With one, the span is placed against the loaded diff here rather
   * than on the surface, because a reference has no annotation for the surface to look up —
   * so what reaches it is a line that exists, and a reference the diff has drifted past
   * falls back to its file exactly as a stranded comment does.
   *
   * Unfolds the target file for the same reason `focusComment` does: a folded file renders
   * no lines, so there would be nothing to land on, and the reader asked for this line. It
   * does *not* clear a soloed layer, which `focusComment` has to — a chip is only live for
   * a path in the surface's own `paths` set, and on a chapter band that set is the solo. */
  focusReference: (path: string, span: ReferenceSpan | null, sessionId?: SessionId) => void;
  /** The diff surface reporting that it has put the jump it owed under the reader's eye:
   * clears the request and leaves any focus (ring, counter) standing. The one writer of
   * `pendingScroll` on its own — see `commentFocus`. */
  scrollServed: (pending: PendingScroll, sessionId?: SessionId) => void;
};

/** What focusing a comment does, short of moving: the chapter to show and the focus to write —
 * shared by `focusComment`, `stepComment` and the comment door so they cannot come to
 * differ about what a jump to a finding does. Null when the id names no comment.
 *
 * `layerId` is the chapter the move would otherwise show — the one soloed now, or the one the
 * comment door is about to solo — and the answer's `layerId` is that, or null when that
 * chapter would hide the finding. */
function commentJump(
  slice: SessionSlice,
  commentId: string,
  layerId: string | null = slice.activeLayerId,
): { layerId: string | null; focus: SliceWrite } | null {
  const comment = slice.comments.find((candidate) => candidate.id === commentId);
  if (comment === undefined) {
    return null;
  }
  // The file hosting the comment, under the path the loaded diff knows it by: an
  // anchor authored before a rename names the old path, and every path below (solo
  // cover, fold, file focus) is keyed on the diff's current one. Falls back to the
  // authored path when no file claims it — an unplaceable comment focuses nothing.
  const hostPath =
    slice.diff.phase === "loaded"
      ? (filesByAnchorPath(slice.diff.files).get(comment.file)?.path ?? comment.file)
      : comment.file;
  // A soloed layer that doesn't cover the target's file would leave its
  // annotation unmounted, so there'd be nothing to scroll to; clear the solo
  // first (the panel lists every comment, soloed-out ones included). The full
  // diff is unaffected, so this only fires when a solo is actually hiding it.
  const clearsSolo =
    layerId !== null &&
    slice.diff.phase === "loaded" &&
    !soloedDiff(slice.diff.files, slice.layers, layerId).files.some(
      (file) => file.path === hostPath,
    );
  // A folded file renders no lines, so its comment cards are not mounted and there is
  // nothing to scroll to — the same reason a solo that hides the file is cleared above.
  // Unfold it rather than refuse the jump: the reader asked for this finding.
  const collapsedFiles = withCollapsed(slice.collapsedFiles, [hostPath], false);
  // The active id is ephemeral (no write-back); the file focus moves with it so
  // the tree and j/k stay on the comment's file — that half persists.
  return {
    layerId: clearsSolo ? null : layerId,
    focus: {
      ...commentFocus(commentId),
      selectedFilePath: hostPath,
      ...(collapsedFiles === slice.collapsedFiles ? {} : { collapsedFiles }),
    },
  };
}

/** Focus a comment and put the diff on it — the one body behind `focusComment` (a jump: the
 * rail's row, a `<Finding>`) and `stepComment` (a walk: `n`/`p`), which differ only in whether
 * moving inside one chapter is a step. Going to a comment is diff navigation, so it leaves a
 * document page — the card is about to be scrolled to, and it lives on the diff surface. */
function goToComment(
  set: Setter,
  get: Getter,
  sessionId: SessionId | undefined,
  commentId: string,
  kind: NavigationKind,
): void {
  withSlice(get, sessionId, (slice, id) => {
    const jump = commentJump(slice, commentId);
    if (jump === null) {
      return;
    }
    moveSlice(
      set,
      get,
      id,
      navigate(slice, get().herePlace(slice), toDiff(jump.layerId), kind),
      jump.focus,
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
      // No write-back: the active layer is a derived view, never a persisted input
      // (it is absent from `persistedSession`), so soloing costs zero bridge calls
      // and a relaunch always reopens on the full diff.
      moveSlice(set, get, id, navigate(slice, get().herePlace(slice), toDiff(layerId), "jump"));
    });
  },

  openPage: (page, sessionId) => {
    withSlice(get, sessionId, (slice, id) => {
      // Already up is a no-op, and has to be said: `navigate` plans a fresh return and
      // records a step each call, so without this the rail's row clicked from its own page
      // would hand the mounted page a request nothing is going to serve, and put a Back on
      // the title bar that goes nowhere.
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
      // A walk, though every arm below changes the surface or the chapter and so is a step
      // regardless: named for what the gesture is, so the rule stays in one place (`navigate`).
      const walk = (to: Destination): void => {
        moveSlice(set, get, id, navigate(slice, get().herePlace(slice), to, "walk"));
      };
      if (isDocument(slice.surface)) {
        // From a document page, forward enters the first chapter; back is the start of the
        // walkthrough, so it stays put rather than wrapping to the end.
        const first = direction === 1 ? (layers[0]?.id ?? null) : null;
        if (first !== null) {
          walk(toDiff(first));
        }
        return;
      }
      // Stepping back off the first chapter returns to the Guide — the walkthrough's real
      // first stop, the page whose sections are the chapters — instead of dead-ending where
      // the reader can still go somewhere.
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
    goToComment(set, get, sessionId, commentId, "jump");
  },

  openLayerFile: (layerId, path, sessionId) => {
    withSlice(get, sessionId, (slice, id) => {
      // `setActiveLayer` and `selectFile`, as the one move they have to be.
      moveSlice(set, get, id, navigate(slice, get().herePlace(slice), toDiff(layerId), "jump"), {
        selectedFilePath: path,
        ...fileFocus(path),
      });
      get().scheduleSessionWriteBack(id);
    });
  },

  openLayerComment: (layerId, commentId, sessionId) => {
    withSlice(get, sessionId, (slice, id) => {
      // The jump is worked out against the chapter the door solos, which is what calling
      // `focusComment` second used to see: a chapter that does not cover its own finding's
      // file (a comment on a file a rollup's child claims) still clears the solo.
      const jump = commentJump(slice, commentId, layerId);
      const to = toDiff(jump === null ? layerId : jump.layerId);
      moveSlice(set, get, id, navigate(slice, get().herePlace(slice), to, "jump"), jump?.focus);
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
      const order = summaryOrder(summaryEntries(slice), slice.resolvedComments);
      const next = stepInOrder(order, slice.activeCommentId, direction);
      if (next !== null) {
        setSlice(set, get, id, rowFocus(next));
      }
    });
  },

  markFinding: (commentId, resolution, sessionId) => {
    withSlice(get, sessionId, (slice, id) => {
      const comment = slice.comments.find((candidate) => candidate.id === commentId);
      if (comment === undefined) {
        return;
      }
      const was = resolutionOf(slice.resolvedComments, comment);
      const word = was === resolution ? null : resolution;
      const order = summaryOrder(summaryEntries(slice), slice.resolvedComments);
      get().setCommentResolution(commentId, word, id);
      // Only a finding leaving the open list hands the focus on; one already in Done stays put.
      if (
        word === null ||
        was !== null ||
        slice.activeCommentId !== commentId ||
        !listsFindings(slice.surface)
      ) {
        return;
      }
      const after = withResolution(slice.resolvedComments, comment, word);
      const byId = new Map(slice.comments.map((candidate) => [candidate.id, candidate]));
      const next = nextOpenFinding(
        order,
        (candidate) => {
          const found = byId.get(candidate);
          return found !== undefined && !isResolved(after, found);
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
      // Walk the file set the surface actually shows: a soloed layer restricts both
      // the diff and this walk, so `n`/`p` never jumps to a comment that isn't on
      // screen. `frozen` places every anchor; otherwise placement is positional.
      const frozen = slice.reviewDiff?.kind === "frozenPatch";
      const visible = sliceSolo(slice).files;
      const entries = navigableEntries(orderedComments(visible, slice.comments, frozen));
      if (entries.length === 0) {
        return;
      }
      const current =
        slice.activeCommentId === null ? -1 : indexOfComment(entries, slice.activeCommentId);
      // From nowhere, forward lands on the first comment and backward on the last;
      // otherwise step and wrap so the ends meet (the counter makes the wrap legible).
      const nextIndex =
        current === -1
          ? direction === 1
            ? 0
            : entries.length - 1
          : (current + direction + entries.length) % entries.length;
      const next = entries[nextIndex];
      if (next !== undefined) {
        goToComment(set, get, id, next.comment.id, "walk");
      }
    });
  },

  clearActiveComment: (sessionId) => {
    withSlice(get, sessionId, (_slice, id) => setSlice(set, get, id, commentFocus(null)));
  },

  focusReference: (path, span, sessionId) => {
    withSlice(get, sessionId, (slice, id) => {
      // A reference to the whole file is plain file navigation, and that already exists.
      if (span === null) {
        get().selectFile(path, id);
        return;
      }
      const file =
        slice.diff.phase === "loaded"
          ? (slice.diff.files.find((candidate) => candidate.path === path) ?? null)
          : null;
      // The layer scroll's own reading of the same question: a frozen embedded patch places
      // every anchor, but only for a file the patch actually carries, so the two surfaces
      // agree about what has drifted.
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
      // Following a reference is diff navigation, so it leaves the page the chip was on — and a
      // jump, so a reference followed from line 40 to line 900 of one file is a step Back undoes.
      const to = toDiff(slice.activeLayerId);
      moveSlice(set, get, id, navigate(slice, get().herePlace(slice), to, "jump"), {
        ...lineFocus({ path, line: resolution.line, side: span.side }),
        selectedFilePath: path,
        ...(collapsedFiles === slice.collapsedFiles ? {} : { collapsedFiles }),
      });
      get().scheduleSessionWriteBack(id);
    });
  },

  scrollServed: (pending, sessionId) => {
    withSlice(get, sessionId, (slice, id) => {
      // Only the request it actually served: a jump the reader made between the surface's
      // scroll and this report is a newer request, and clearing it would drop that
      // reader's jump on the floor.
      if (slice.pendingScroll === null || !samePendingScroll(slice.pendingScroll, pending)) {
        return;
      }
      setSlice(set, get, id, { pendingScroll: null });
    });
  },
});

/** The Summary's own reading of the comments: the whole loaded diff (the page lists every finding,
 * whatever was soloed before it opened), and with no diff yet every comment unplaced in path
 * order — which is what the page draws, row for row. */
function summaryEntries(slice: SessionSlice): ReturnType<typeof orderedComments> {
  const frozen = slice.reviewDiff?.kind === "frozenPatch";
  const files = slice.diff.phase === "loaded" ? slice.diff.files : [];
  return orderedComments(files, slice.comments, frozen);
}
