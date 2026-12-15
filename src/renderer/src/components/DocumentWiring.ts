import { useMemo } from "react";
import type { Comment, ReviewLayer } from "../../../shared/review";
import type { ChapterLinks } from "@/lib/chapter-link";
import { figureFiles, type FigureFiles } from "@/lib/document-figures";
import type { FindingLinks } from "@/lib/finding-link";
import { headSource, type HeadSource } from "@/lib/head-files";
import { selectActiveSlice, useReviewStore } from "@/stores/review";

// Stable empty arrays: a fresh [] from a selector re-renders in a loop.
export const EMPTY_COMMENTS: Comment[] = [];
export const EMPTY_LAYERS: ReviewLayer[] = [];

type DocumentWiring = {
  figures: FigureFiles;
  head: HeadSource | null;
  chapters: ChapterLinks;
  findings: FindingLinks;
};

export function useDocumentWiring(): DocumentWiring {
  const layers = useReviewStore((state) => selectActiveSlice(state)?.layers ?? EMPTY_LAYERS);
  const comments = useReviewStore((state) => selectActiveSlice(state)?.comments ?? EMPTY_COMMENTS);
  const diff = useReviewStore((state) => selectActiveSlice(state)?.diff ?? null);
  const frozen = useReviewStore(
    (state) => selectActiveSlice(state)?.reviewDiff?.kind === "frozenPatch",
  );
  const narrowed = useReviewStore(
    (state) => (selectActiveSlice(state)?.reviewSubrange ?? null) !== null,
  );
  const repoPath = useReviewStore((state) => selectActiveSlice(state)?.repo.path ?? null);
  const reviewedHead = useReviewStore(
    (state) => selectActiveSlice(state)?.reviewOrigin?.reviewedHead ?? null,
  );
  const reviewHeadRef = useReviewStore(
    (state) => selectActiveSlice(state)?.reviewOrigin?.head ?? null,
  );
  const setActiveLayer = useReviewStore((state) => state.setActiveLayer);
  const focusComment = useReviewStore((state) => state.focusComment);

  const figures = useMemo(() => figureFiles(diff, narrowed), [diff, narrowed]);
  const head = useMemo(
    () => headSource({ frozen, repoPath, reviewedHead, head: reviewHeadRef }),
    [frozen, repoPath, reviewedHead, reviewHeadRef],
  );
  const chapters = useMemo(
    (): ChapterLinks => ({ layers, onOpen: setActiveLayer }),
    [layers, setActiveLayer],
  );
  const findings = useMemo(
    (): FindingLinks => ({ comments, onOpen: focusComment }),
    [comments, focusComment],
  );
  return { figures, head, chapters, findings };
}
