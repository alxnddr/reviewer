import { assertNever } from "../../../shared/assert";
import type { EditorOpenFailure } from "../../../shared/editor-ipc";

export function editorOpenFailureMessage(failure: EditorOpenFailure): string {
  switch (failure.code) {
    case "noSession":
      return "That tab is no longer open.";
    case "notLive":
      return "This review is reading its own copy of the diff, so there is no checkout to open a file from. Locate the repository first.";
    case "noEditor":
      return "No editor is chosen. Pick one under Settings ▸ Editor.";
    case "outsideRepo":
      return "That path leads outside the repository, so it was not opened.";
    case "missing":
      return "That file is not on disk in this checkout — deleted by the change, or the checkout has moved on.";
    default:
      return assertNever(failure);
  }
}
