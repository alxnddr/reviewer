import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import type { CodeViewHandle } from "@pierre/diffs/react";
import type { DiffSlot } from "../../../../shared/diff/comment-annotations";
import type { PatchFile } from "../../../../shared/diff/patch";
import { clamp } from "../../../../shared/clamp";
import {
  buildSearchIndex,
  findMatches,
  partialSignature,
  type DiffLineRef,
  type SearchIndexLine,
} from "./search";
import { modalOpen } from "@/lib/shortcut-guard";

const EMPTY_INDEX: readonly SearchIndexLine[] = [];

export type DiffSearchState = {
  open: boolean;
  query: string;
  caseSensitive: boolean;
  matchCount: number;
  activePosition: number;
  focusNonce: number;
  openSearch: () => void;
  closeSearch: () => void;
  setQuery: (query: string) => void;
  toggleCaseSensitive: () => void;
  goToNext: () => void;
  goToPrevious: () => void;
};

type RevealMatch = {
  handleRef: RefObject<CodeViewHandle<DiffSlot> | null>;
  open: boolean;
  matches: readonly DiffLineRef[];
  activeIndex: number;
  setActiveIndex: (index: number) => void;
  collapsedPaths: ReadonlySet<string>;
  onExpand: (path: string, collapsed: boolean) => void;
};

function useRevealMatch({
  handleRef,
  open,
  matches,
  activeIndex,
  setActiveIndex,
  collapsedPaths,
  onExpand,
}: RevealMatch): void {
  useEffect(() => {
    const handle = handleRef.current;
    if (handle === null) {
      return;
    }
    if (!open || matches.length === 0) {
      handle.clearSelectedLines();
      return;
    }
    const clamped = clamp(activeIndex, 0, matches.length - 1);
    if (clamped !== activeIndex) {
      setActiveIndex(clamped);
      return;
    }
    const match = matches[clamped];
    if (match === undefined) {
      return;
    }
    if (collapsedPaths.has(match.fileId)) {
      onExpand(match.fileId, false);
      return;
    }
    handle.setSelectedLines({
      id: match.fileId,
      range: { start: match.lineNumber, end: match.lineNumber, side: match.side },
    });
    handle.scrollTo({
      type: "line",
      id: match.fileId,
      lineNumber: match.lineNumber,
      side: match.side,
      align: "center",
      behavior: "instant",
    });
  }, [handleRef, open, matches, activeIndex, setActiveIndex, collapsedPaths, onExpand]);
}

function useFindShortcut(openSearch: () => void): void {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (
        (event.metaKey || event.ctrlKey) &&
        !event.altKey &&
        event.key.toLowerCase() === "f" &&
        !modalOpen()
      ) {
        event.preventDefault();
        openSearch();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [openSearch]);
}

export function useDiffSearch(
  handleRef: RefObject<CodeViewHandle<DiffSlot> | null>,
  files: readonly PatchFile[],
  collapsedPaths: ReadonlySet<string>,
  onExpand: (path: string, collapsed: boolean) => void,
): DiffSearchState {
  const [open, setOpen] = useState(false);
  const [query, setQueryText] = useState("");
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const [focusNonce, setFocusNonce] = useState(0);

  // Pierre hydrates fileDiff in place on context expansion, so files keeps its identity.
  const filesPartialSignature = partialSignature(files);
  const index = useMemo(
    () => (open ? buildSearchIndex(files) : EMPTY_INDEX),
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- the signature is the rebuild key
    [open, files, filesPartialSignature],
  );
  const matches = useMemo(
    () => findMatches(index, { text: query, caseSensitive }),
    [index, query, caseSensitive],
  );

  const matchesRef = useRef<readonly DiffLineRef[]>(matches);
  matchesRef.current = matches;

  useRevealMatch({
    handleRef,
    open,
    matches,
    activeIndex,
    setActiveIndex,
    collapsedPaths,
    onExpand,
  });

  const openSearch = useCallback(() => {
    setOpen(true);
    setFocusNonce((nonce) => nonce + 1);
  }, []);

  const closeSearch = useCallback(() => setOpen(false), []);

  const setQuery = useCallback((next: string) => {
    setQueryText(next);
    setActiveIndex(0);
  }, []);
  const toggleCaseSensitive = useCallback(() => {
    setCaseSensitive((value) => !value);
    setActiveIndex(0);
  }, []);

  const goToNext = useCallback(() => {
    const count = matchesRef.current.length;
    if (count > 0) {
      setActiveIndex((current) => (current + 1) % count);
    }
  }, []);
  const goToPrevious = useCallback(() => {
    const count = matchesRef.current.length;
    if (count > 0) {
      setActiveIndex((current) => (current - 1 + count) % count);
    }
  }, []);

  useFindShortcut(openSearch);

  return {
    open,
    query,
    caseSensitive,
    matchCount: matches.length,
    activePosition: matches.length === 0 ? 0 : Math.min(activeIndex, matches.length - 1) + 1,
    focusNonce,
    openSearch,
    closeSearch,
    setQuery,
    toggleCaseSensitive,
    goToNext,
    goToPrevious,
  };
}
