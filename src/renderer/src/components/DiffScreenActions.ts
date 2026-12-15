import { useCallback } from "react";
import type { SessionId } from "../../../shared/session";
import { useReviewStore, type PlaceReader } from "@/stores/review";

// Binds the session at render so a write landing after a tab switch goes to the session it came from.
function useSessionBound<A extends unknown[]>(
  fn: (...args: [...A, SessionId]) => void,
  sessionId: SessionId | null,
): (...args: A) => void {
  return useCallback(
    (...args: A) => {
      if (sessionId !== null) {
        fn(...args, sessionId);
      }
    },
    [fn, sessionId],
  );
}

export function useDiffActions(sessionId: SessionId | null) {
  const registerPlaceReader = useReviewStore((state) => state.registerPlaceReader);
  return {
    onScrollTop: useSessionBound(
      useReviewStore((state) => state.setScrollTop),
      sessionId,
    ),
    onAddComment: useSessionBound(
      useReviewStore((state) => state.addComment),
      sessionId,
    ),
    onEditComment: useSessionBound(
      useReviewStore((state) => state.editComment),
      sessionId,
    ),
    onDiscardComment: useSessionBound(
      useReviewStore((state) => state.discardComment),
      sessionId,
    ),
    onSetCommentDiscard: useSessionBound(
      useReviewStore((state) => state.setCommentDiscard),
      sessionId,
    ),
    onStepComment: useSessionBound(
      useReviewStore((state) => state.stepComment),
      sessionId,
    ),
    onClearActiveComment: useSessionBound(
      useReviewStore((state) => state.clearActiveComment),
      sessionId,
    ),
    onScrollServed: useSessionBound(
      useReviewStore((state) => state.scrollServed),
      sessionId,
    ),
    onSetFileCollapsed: useSessionBound(
      useReviewStore((state) => state.setFileCollapsed),
      sessionId,
    ),
    onSelectReference: useSessionBound(
      useReviewStore((state) => state.focusReference),
      sessionId,
    ),
    onResetReviewSubrange: useSessionBound(
      useReviewStore((state) => state.resetReviewSubrange),
      sessionId,
    ),
    // Not useSessionBound, which drops the return value; registering returns the unregister.
    registerPlaceReader: useCallback(
      (reader: PlaceReader): (() => void) =>
        sessionId === null ? () => {} : registerPlaceReader(sessionId, reader),
      [registerPlaceReader, sessionId],
    ),
  };
}
