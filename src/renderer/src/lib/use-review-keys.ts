import { useEffect } from "react";
import { openActiveOnGitHub } from "@/components/OpenOnGitHub";
import { editorRequestFor } from "@/lib/editor-target";
import { nextRegion, visibleRegions } from "@/lib/focus-regions";
import type { DocPage } from "@/lib/scroll";
import {
  answersEnter,
  isEditable,
  keyTarget,
  modalOpen,
  shortcutBlocked,
} from "@/lib/shortcut-guard";
import { useEditorStore } from "@/stores/editor";
import { selectActiveSlice, useReviewStore } from "@/stores/review";
import { listsFindings, type Surface } from "@/stores/review/slice";

function pageForKey(key: string): DocPage | null {
  switch (key) {
    case "o":
      return "summary";
    case "O":
      return "guide";
    default:
      return null;
  }
}

// Store state is read at the press, not subscribed: a subscription re-rendered the whole app on
// every page switch.
function activeSurface(): Surface {
  return selectActiveSlice(useReviewStore.getState())?.surface ?? "diff";
}

export function usePageShortcuts(): void {
  const hasOverview = useReviewStore((state) => selectActiveSlice(state)?.overview != null);
  const openPage = useReviewStore((state) => state.openPage);
  const closePage = useReviewStore((state) => state.closePage);

  useEffect(() => {
    if (!hasOverview) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      const page = pageForKey(event.key);
      if (page === null || shortcutBlocked(event)) {
        return;
      }
      event.preventDefault();
      if (activeSurface() === page) {
        closePage();
      } else {
        openPage(page);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [hasOverview, openPage, closePage]);
}

function openFocusedInEditor(): void {
  const slice = selectActiveSlice(useReviewStore.getState());
  if (slice === null) {
    return;
  }
  const target = editorRequestFor({
    files: slice.diff.phase === "loaded" ? slice.diff.files : null,
    selectedFilePath: slice.selectedFilePath,
    activeCommentId: slice.activeCommentId,
    comments: slice.comments,
  });
  if (target !== null) {
    void useEditorStore.getState().open({ kind: "file", sessionId: slice.id, ...target });
  }
}

function toggleFocusedRow(event: KeyboardEvent): void {
  const slice = selectActiveSlice(useReviewStore.getState());
  // A focused control the browser presses on Enter (the tree's shadow-root rows too) handles it.
  if (
    slice === null ||
    !listsFindings(slice.surface) ||
    slice.activeCommentId === null ||
    answersEnter(keyTarget(event))
  ) {
    return;
  }
  event.preventDefault();
  useReviewStore.getState().toggleFinding(slice.activeCommentId);
}

function onReviewKey(event: KeyboardEvent): void {
  const review = useReviewStore.getState();
  switch (event.key) {
    case "e":
      event.preventDefault();
      openFocusedInEditor();
      break;
    case "g":
    case "G":
      event.preventDefault();
      openActiveOnGitHub(event.key === "g" ? "pullRequest" : "focused");
      break;
    case "j":
    case "k":
      event.preventDefault();
      review.selectAdjacentFile(event.key === "j" ? 1 : -1);
      break;
    case "n":
    case "p": {
      event.preventDefault();
      const direction = event.key === "n" ? 1 : -1;
      if (listsFindings(activeSurface())) {
        review.stepFinding(direction);
      } else {
        review.stepComment(direction);
      }
      break;
    }
    case "Enter":
      toggleFocusedRow(event);
      break;
    case "r":
      event.preventDefault();
      review.toggleFileRead();
      break;
    case "R":
      event.preventDefault();
      review.markFileReadAndAdvance();
      break;
    case "Escape":
      // No preventDefault: the layer tree and filter fields also use Escape.
      review.clearActiveComment();
      break;
    default:
      break;
  }
}

export function useReviewShortcuts(): void {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (!shortcutBlocked(event)) {
        onReviewKey(event);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);
}

export function useRegionShortcut(): void {
  useEffect(() => {
    // Fires inside text fields on purpose: F6 is how focus leaves the filter.
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== "F6" || event.metaKey || event.ctrlKey || event.altKey) {
        return;
      }
      const target = nextRegion(visibleRegions(), document.activeElement, event.shiftKey ? -1 : 1);
      if (target === null) {
        return;
      }
      event.preventDefault();
      target.focus();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);
}

export function useHistoryCommands(): void {
  const goBack = useReviewStore((state) => state.goBack);
  const goForward = useReviewStore((state) => state.goForward);

  useEffect(() => {
    // Blocked while typing or under a modal: Back unmounts the diff pane and its unsaved draft.
    const blocked = (): boolean => isEditable(document.activeElement) || modalOpen();
    const go = (direction: "back" | "forward"): void => {
      if (blocked()) {
        return;
      }
      if (direction === "back") {
        goBack();
      } else {
        goForward();
      }
    };
    // Chromium reports the mouse's back and forward buttons as mouseup buttons 3 and 4.
    const onMouseUp = (event: MouseEvent): void => {
      if (event.button !== 3 && event.button !== 4) {
        return;
      }
      event.preventDefault();
      go(event.button === 3 ? "back" : "forward");
    };
    window.addEventListener("mouseup", onMouseUp);
    const unsubscribe = window.reviewer?.onHistoryCommand(go);
    return () => {
      window.removeEventListener("mouseup", onMouseUp);
      unsubscribe?.();
    };
  }, [goBack, goForward]);
}
