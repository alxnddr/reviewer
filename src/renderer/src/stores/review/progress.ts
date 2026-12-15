import type { StateCreator } from "zustand";
import { clamp } from "../../../../shared/clamp";
import type { PatchFile } from "../../../../shared/diff/patch";
import { findLayer, soloFiles } from "../../../../shared/layers";
import type { SessionId } from "../../../../shared/session";
import { isFileRead, markFilesRead, nextUnreadFile, withCollapsed } from "../../lib/read-progress";
import { withDiscard, type CommentDiscard } from "../../../../shared/comment-discard";
import {
  fileFocus,
  moveSlice,
  withWrite,
  navigate,
  setSlice,
  sliceSolo,
  withSlice,
  toDiff,
  type Getter,
  type Move,
  type NavigationKind,
  type SessionSlice,
  type Setter,
} from "./slice";
import type { ReviewState } from "./state";

export type ProgressSlice = {
  selectFile: (path: string, sessionId?: SessionId) => void;
  selectAdjacentFile: (direction: 1 | -1, sessionId?: SessionId) => void;
  setScrollTop: (scrollTop: number, sessionId?: SessionId) => void;
  setFileRead: (path: string, read: boolean, sessionId?: SessionId) => void;
  toggleFileRead: (path?: string | null, sessionId?: SessionId) => void;
  markFileReadAndAdvance: (sessionId?: SessionId) => void;
  setLayerRead: (layerId: string, read: boolean, sessionId?: SessionId) => void;
  clearFilesRead: (paths: readonly string[], sessionId?: SessionId) => void;
  setFileCollapsed: (path: string, collapsed: boolean, sessionId?: SessionId) => void;
  setCommentDiscard: (
    commentId: string,
    discard: CommentDiscard | null,
    sessionId?: SessionId,
  ) => void;
};

type ReadChange = { files: readonly PatchFile[]; read: boolean; move?: Move };

function applyRead(set: Setter, get: Getter, sessionId: SessionId, change: ReadChange): void {
  const { files, read } = change;
  const slice = get().sessions[sessionId];
  if (slice === undefined) {
    return;
  }
  const readFiles = markFilesRead(slice.readFiles, files, read);
  const collapsedFiles = withCollapsed(
    slice.collapsedFiles,
    files.map((file) => file.path),
    read,
  );
  const write = { readFiles, collapsedFiles };
  const wrote =
    change.move === undefined
      ? setSlice(set, get, sessionId, write)
      : moveSlice(set, get, sessionId, withWrite(change.move, write));
  if (wrote) {
    get().scheduleSessionWriteBack(sessionId);
  }
}

function fileMove(get: Getter, slice: SessionSlice, kind: NavigationKind): Move {
  return navigate(slice, get().herePlace(slice), toDiff(slice.activeLayerId), kind);
}

export const createProgressSlice: StateCreator<ReviewState, [], [], ProgressSlice> = (
  set,
  get,
) => ({
  selectFile: (path, sessionId) => {
    withSlice(get, sessionId, (slice, id) => {
      moveSlice(
        set,
        get,
        id,
        withWrite(fileMove(get, slice, "jump"), {
          selectedFilePath: path,
          ...fileFocus(path),
        }),
      );
      get().scheduleSessionWriteBack(id);
    });
  },

  selectAdjacentFile: (direction, sessionId) => {
    withSlice(get, sessionId, (slice, id) => {
      if (slice.diff.phase !== "loaded" || slice.diff.files.length === 0) {
        return;
      }
      const files = sliceSolo(slice).files;
      if (files.length === 0) {
        return;
      }
      const currentIndex = files.findIndex((file) => file.path === slice.selectedFilePath);
      const start = direction === 1 ? 0 : files.length - 1;
      const nextIndex =
        currentIndex === -1 ? start : clamp(currentIndex + direction, 0, files.length - 1);
      const next = files[nextIndex];
      if (next && next.path !== slice.selectedFilePath) {
        moveSlice(
          set,
          get,
          id,
          withWrite(fileMove(get, slice, "walk"), {
            selectedFilePath: next.path,
            ...fileFocus(next.path),
          }),
        );
        get().scheduleSessionWriteBack(id);
      }
    });
  },

  setScrollTop: (scrollTop, sessionId) => {
    if (!Number.isFinite(scrollTop)) {
      return;
    }
    withSlice(get, sessionId, (_slice, id) => {
      setSlice(set, get, id, { scrollTop: Math.max(0, scrollTop) });
      get().scheduleSessionWriteBack(id);
    });
  },

  setFileRead: (path, read, sessionId) => {
    withSlice(get, sessionId, (slice, id) => {
      if (slice.diff.phase !== "loaded") {
        return;
      }
      const file = slice.diff.files.find((candidate) => candidate.path === path);
      if (file === undefined) {
        return;
      }
      applyRead(set, get, id, { files: [file], read });
    });
  },

  toggleFileRead: (path, sessionId) => {
    withSlice(get, sessionId, (slice, id) => {
      if (slice.diff.phase !== "loaded") {
        return;
      }
      const target = path ?? slice.selectedFilePath;
      const file = slice.diff.files.find((candidate) => candidate.path === target);
      if (file === undefined) {
        return;
      }
      applyRead(set, get, id, { files: [file], read: !isFileRead(slice.readFiles, file) });
    });
  },

  markFileReadAndAdvance: (sessionId) => {
    withSlice(get, sessionId, (slice, id) => {
      if (slice.diff.phase !== "loaded") {
        return;
      }
      const file = slice.diff.files.find((candidate) => candidate.path === slice.selectedFilePath);
      if (file === undefined) {
        return;
      }
      const next = nextUnreadFile(sliceSolo(slice).files, slice.readFiles, file.path);
      applyRead(set, get, id, {
        files: [file],
        read: true,
        ...(next === null
          ? {}
          : {
              move: withWrite(fileMove(get, slice, "walk"), {
                selectedFilePath: next,
                ...fileFocus(next),
              }),
            }),
      });
    });
  },

  setLayerRead: (layerId, read, sessionId) => {
    withSlice(get, sessionId, (slice, id) => {
      if (slice.diff.phase !== "loaded") {
        return;
      }
      const layers = sliceSolo(slice).layers;
      const layer = findLayer(layers, layerId);
      if (layer === null) {
        return;
      }
      applyRead(set, get, id, { files: soloFiles(slice.diff.files, layer, layers), read });
    });
  },

  clearFilesRead: (paths, sessionId) => {
    withSlice(get, sessionId, (slice, id) => {
      if (slice.diff.phase !== "loaded") {
        return;
      }
      const wanted = new Set(paths);
      applyRead(set, get, id, {
        files: slice.diff.files.filter((file) => wanted.has(file.path)),
        read: false,
      });
    });
  },

  setCommentDiscard: (commentId, discard, sessionId) => {
    withSlice(get, sessionId, (slice, id) => {
      const comment = slice.comments.find((candidate) => candidate.id === commentId);
      if (comment === undefined) {
        return;
      }
      const discards = withDiscard(slice.discards, comment, discard);
      if (discards === slice.discards) {
        return;
      }
      setSlice(set, get, id, { discards });
      get().scheduleSessionWriteBack(id);
    });
  },

  setFileCollapsed: (path, collapsed, sessionId) => {
    withSlice(get, sessionId, (slice, id) => {
      const collapsedFiles = withCollapsed(slice.collapsedFiles, [path], collapsed);
      if (collapsedFiles !== slice.collapsedFiles) {
        setSlice(set, get, id, { collapsedFiles });
        get().scheduleSessionWriteBack(id);
      }
    });
  },
});
