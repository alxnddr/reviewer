import { useEffect, useMemo, useRef, useState, type ReactElement } from "react";
import { FileTree, useFileTree } from "@pierre/trees/react";
import type { GitStatus } from "@pierre/trees";
import { Search } from "lucide-react";
import { assertNever } from "../../../shared/assert";
import { countLabel } from "../../../shared/plural";
import { commentCountsByFile } from "@/lib/diff/comment-navigation";
import { RailFoot, RailNote } from "@/components/rail";
import { Button } from "@/components/ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { TooltipHint } from "@/components/ui/tooltip";
import { ReadRing, readLabel } from "@/components/ReadRing";
import type { FileChangeStatus, PatchFile } from "../../../shared/diff/patch";
import { NO_READ_FILES, readPaths, tallyRead } from "@/lib/read-progress";
import { fuzzyMatches } from "@/lib/fuzzy";
import {
  selectActiveSlice,
  selectSoloedDiff,
  useReviewStore,
  selectActiveComments,
} from "@/stores/review";
import { useSettingsStore } from "@/stores/settings";

function toTreeGitStatus(status: FileChangeStatus): GitStatus {
  switch (status) {
    case "added":
      return "added";
    case "modified":
      return "modified";
    case "deleted":
      return "deleted";
    case "renamed":
      return "renamed";
    default:
      return assertNever(status);
  }
}

const EMPTY_FILES: PatchFile[] = [];

export function FileTreePanel(): ReactElement {
  const [filter, setFilter] = useState("");
  const files = useReviewStore((state) => selectSoloedDiff(state).files);
  const loadedFiles = useReviewStore((state) => {
    const diff = selectActiveSlice(state)?.diff;
    return diff !== undefined && diff.phase === "loaded" ? diff.files : EMPTY_FILES;
  });
  const comments = useReviewStore(selectActiveComments);
  const commentCounts = useMemo(
    () => commentCountsByFile(loadedFiles, comments),
    [loadedFiles, comments],
  );
  const readFiles = useReviewStore((state) => selectActiveSlice(state)?.readFiles ?? NO_READ_FILES);
  const clearFilesRead = useReviewStore((state) => state.clearFilesRead);
  const visibleFiles = useMemo(
    () => files.filter((file) => fuzzyMatches(filter, file.path)),
    [files, filter],
  );
  const tally = useMemo(() => tallyRead(files, readFiles), [files, readFiles]);
  const flattenFolders = useSettingsStore((state) => state.resolved.fileTreeFlattenFolders);

  return (
    <div data-file-tree className="flex min-h-0 flex-1 flex-col">
      <div className="shrink-0 px-2 pt-2">
        <InputGroup variant="search">
          <InputGroupAddon>
            <Search aria-hidden="true" />
          </InputGroupAddon>
          <InputGroupInput
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape" && filter !== "") {
                event.stopPropagation();
                setFilter("");
              }
            }}
            placeholder="Filter files"
            aria-label="Filter files"
            spellCheck={false}
          />
        </InputGroup>
      </div>
      {visibleFiles.length === 0 ? (
        <RailNote>No files match the filter.</RailNote>
      ) : (
        <ChangedFileTree
          key={`${flattenFolders ? "flat" : "nested"}\n${visibleFiles.map((file) => file.path).join("\n")}`}
          files={visibleFiles}
          commentCounts={commentCounts}
          readPaths={readPaths(visibleFiles, readFiles)}
          flattenFolders={flattenFolders}
        />
      )}
      {files.length > 0 && <ReadStatusLine files={files} onClear={clearFilesRead} tally={tally} />}
    </div>
  );
}

type ReadStatusLineProps = {
  files: PatchFile[];
  tally: ReturnType<typeof tallyRead>;
  onClear: (paths: readonly string[]) => void;
};

function ReadStatusLine({ files, tally, onClear }: ReadStatusLineProps): ReactElement {
  return (
    <RailFoot>
      <ReadRing tally={tally} />
      <span className="min-w-0 truncate tabular-nums">{readLabel(tally)}</span>
      {tally.read > 0 && (
        <TooltipHint
          side="top"
          align="end"
          content={files.length === tally.total ? "Mark these files unread" : "Mark unread"}
        >
          <Button
            variant="chrome"
            size="xs"
            onClick={() => onClear(files.map((file) => file.path))}
            className="ml-auto shrink-0 text-text-muted"
          >
            Reset
          </Button>
        </TooltipHint>
      )}
    </RailFoot>
  );
}

type ChangedFileTreeProps = {
  files: PatchFile[];
  commentCounts: Map<string, number>;
  readPaths: ReadonlySet<string>;
  flattenFolders: boolean;
};

function ChangedFileTree({
  files,
  commentCounts,
  readPaths: read,
  flattenFolders,
}: ChangedFileTreeProps): ReactElement {
  // Off the diff no row is selected, so a click on the file last read still opens it.
  const selectedFilePath = useReviewStore((state) => {
    const slice = selectActiveSlice(state);
    return slice?.surface === "diff" ? slice.selectedFilePath : null;
  });
  const selectFile = useReviewStore((state) => state.selectFile);

  // Pierre captures options at construction; the decoration reads live values through refs.
  const countsRef = useRef(commentCounts);
  countsRef.current = commentCounts;

  const readRef = useRef(read);
  readRef.current = read;

  const selectedRef = useRef(selectedFilePath);
  selectedRef.current = selectedFilePath;

  const { model } = useFileTree({
    paths: files.map((file) => file.path),
    gitStatus: files.map((file) => ({
      path: file.path,
      status: toTreeGitStatus(file.status),
    })),
    flattenEmptyDirectories: flattenFolders,
    density: "compact",
    initialExpansion: "open",
    initialSelectedPaths: selectedFilePath === null ? [] : [selectedFilePath],
    onSelectionChange: (selected) => {
      const path = selected[0];
      // Pierre reports programmatic selections too; drop the echo of the store's own value.
      if (path !== undefined && path !== selectedRef.current) {
        selectFile(path);
      }
    },
    renderRowDecoration: (context) => {
      if (context.item.kind !== "file") {
        return null;
      }
      const count = countsRef.current.get(context.item.path) ?? 0;
      const comments = countLabel(count, "comment");
      if (readRef.current.has(context.item.path)) {
        return { text: "✓", title: count === 0 ? "Read" : `Read, ${comments}` };
      }
      if (count === 0) {
        return null;
      }
      return { text: String(count), title: comments };
    },
  });

  const lastPainted = useRef(read);
  useEffect(() => {
    if (read === lastPainted.current) {
      return;
    }
    lastPainted.current = read;
    // Pierre has no per-row invalidation; setComposition with the same composition repaints.
    model.setComposition(model.getComposition());
  }, [model, read]);

  const lastScrolledPath = useRef(selectedFilePath);
  useEffect(() => {
    if (selectedFilePath === null) {
      for (const path of model.getSelectedPaths()) {
        model.getItem(path)?.deselect();
      }
      return;
    }
    const selected = model.getSelectedPaths();
    const alreadySelected = selected.length === 1 && selected[0] === selectedFilePath;
    if (!alreadySelected) {
      for (const path of selected) {
        if (path !== selectedFilePath) {
          // item.select() adds to the selection; deselect stale rows first.
          model.getItem(path)?.deselect();
        }
      }
      if (!selected.includes(selectedFilePath)) {
        model.getItem(selectedFilePath)?.select();
      }
    }
    if (selectedFilePath !== lastScrolledPath.current) {
      model.scrollToPath(selectedFilePath);
    }
    lastScrolledPath.current = selectedFilePath;
  }, [model, selectedFilePath]);

  return (
    <div className="min-h-0 flex-1 pt-2">
      <FileTree model={model} className="h-full" />
    </div>
  );
}
