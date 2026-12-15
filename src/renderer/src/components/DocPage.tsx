import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
  type RefObject,
} from "react";
import { cn } from "@/lib/utils";
import { assertNever } from "../../../shared/assert";
import type { CommitSha } from "../../../shared/git";
import type { PatchFile } from "../../../shared/diff/patch";
import type { PullRequest } from "../../../shared/pull-request";
import type { PullRequestWorktree } from "../../../shared/pull-request-ipc";
import type { Comment, ReviewLayer, ReviewOverview } from "../../../shared/review";
import { layerSectionDomId } from "@/components/OverviewLayerSection";
import type { ChapterLinks } from "@/lib/chapter-link";
import { figureFiles, type FigureFiles } from "@/lib/document-figures";
import type { FindingLinks } from "@/lib/finding-link";
import { headSource, type HeadSource } from "@/lib/head-files";
import { buildOverview, type OverviewModel } from "@/lib/overview";
import type { MovedProgress, PullRequestMoved } from "@/lib/pull-request-moved";
import { NO_READ_FILES } from "@/lib/read-progress";
import { reviewDrift, type ReviewDrift } from "@/lib/review-drift";
import { createScrollCapture, docMountReturn, type DocPage, type DocReturn } from "@/lib/scroll";
import { usePullRequestMoved } from "@/lib/use-pull-request-moved";
import { selectActiveSlice, useReviewStore } from "@/stores/review";
import type { WalkthroughSlice } from "@/stores/review/walkthrough";

function useDocPosition(page: DocPage): {
  ref: RefObject<HTMLDivElement | null>;
  onScroll: () => void;
} {
  const ref = useRef<HTMLDivElement>(null);
  const setDocTop = useReviewStore((state) => state.setDocTop);
  const registerPlaceReader = useReviewStore((state) => state.registerPlaceReader);
  const [mount] = useState(() => {
    const state = useReviewStore.getState();
    const slice = selectActiveSlice(state);
    const top = slice?.docTops[page] ?? 0;
    return {
      sessionId: state.activeSessionId,
      top,
      docReturn: slice === null ? null : docMountReturn(page, slice.docReturn, slice.docTops),
    };
  });

  useLayoutEffect(() => {
    const scroller = ref.current;
    if (scroller !== null && mount.docReturn !== null) {
      serveDocReturn(scroller, mount.docReturn, mount.top);
    }
  }, [mount]);

  const capture = useMemo(
    () =>
      createScrollCapture((top) => {
        if (mount.sessionId !== null) {
          setDocTop(page, top, mount.sessionId);
        }
      }),
    [mount, page, setDocTop],
  );
  useEffect(() => () => capture.flush(), [capture]);

  useEffect(() => {
    if (mount.sessionId === null) {
      return;
    }
    return registerPlaceReader(mount.sessionId, () => ({
      kind: page,
      top: ref.current?.scrollTop ?? mount.top,
    }));
  }, [mount, page, registerPlaceReader]);

  return {
    ref,
    onScroll: () => {
      if (ref.current !== null) {
        capture.notify(ref.current.scrollTop);
      }
    },
  };
}

function serveDocReturn(scroller: HTMLElement, docReturn: DocReturn, top: number): void {
  switch (docReturn.kind) {
    case "position":
      scroller.scrollTop = docReturn.top;
      return;
    case "chapter": {
      const section = document.getElementById(layerSectionDomId(docReturn.layerId));
      if (section === null) {
        scroller.scrollTop = top;
      } else {
        section.scrollIntoView({ block: "start" });
      }
      return;
    }
    default:
      return assertNever(docReturn);
  }
}

const EMPTY_COMMENTS: Comment[] = [];
const EMPTY_LAYERS: ReviewLayer[] = [];

export type DocumentProse = {
  overview: ReviewOverview | null;
  layers: ReviewLayer[];
  comments: Comment[];
  files: PatchFile[] | null;
  frozen: boolean;
  overviewModel: OverviewModel;
  filePaths: string[];
  figures: FigureFiles;
  head: HeadSource | null;
  chapters: ChapterLinks;
  findings: FindingLinks;
  pr: PullRequest | null;
  reviewedHead: CommitSha | null;
  moved: PullRequestMoved | null;
  worktree: PullRequestWorktree | null;
  progress: MovedProgress;
  drift: ReviewDrift | null;
  setActiveLayer: WalkthroughSlice["setActiveLayer"];
  focusReference: WalkthroughSlice["focusReference"];
};

export function useDocumentProse(): DocumentProse {
  const overview = useReviewStore((state) => selectActiveSlice(state)?.overview ?? null);
  const layers = useReviewStore((state) => selectActiveSlice(state)?.layers ?? EMPTY_LAYERS);
  const comments = useReviewStore((state) => selectActiveSlice(state)?.comments ?? EMPTY_COMMENTS);
  const diff = useReviewStore((state) => selectActiveSlice(state)?.diff ?? null);
  const frozen = useReviewStore(
    (state) => selectActiveSlice(state)?.reviewDiff?.kind === "frozenPatch",
  );
  const reviewDiff = useReviewStore((state) => selectActiveSlice(state)?.reviewDiff ?? null);
  const log = useReviewStore((state) => selectActiveSlice(state)?.log ?? null);
  const reviewedHead = useReviewStore(
    (state) => selectActiveSlice(state)?.reviewOrigin?.reviewedHead ?? null,
  );
  const repoPath = useReviewStore((state) => selectActiveSlice(state)?.repo.path ?? null);
  const reviewHeadRef = useReviewStore(
    (state) => selectActiveSlice(state)?.reviewOrigin?.head ?? null,
  );
  const readFiles = useReviewStore((state) => selectActiveSlice(state)?.readFiles ?? NO_READ_FILES);
  const pr = useReviewStore((state) => selectActiveSlice(state)?.reviewOrigin?.pr ?? null);
  const { moved, worktree, progress } = usePullRequestMoved(pr, reviewedHead, repoPath);
  const setActiveLayer = useReviewStore((state) => state.setActiveLayer);
  const focusReference = useReviewStore((state) => state.focusReference);
  const focusComment = useReviewStore((state) => state.focusComment);

  const files = diff !== null && diff.phase === "loaded" ? diff.files : null;
  const overviewModel = useMemo(
    () => buildOverview({ layers, files: files ?? [], comments, frozen, readFiles }),
    [layers, files, comments, frozen, readFiles],
  );
  const filePaths = useMemo(() => (files ?? []).map((file) => file.path), [files]);
  const narrowed = useReviewStore(
    (state) => (selectActiveSlice(state)?.reviewSubrange ?? null) !== null,
  );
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
  const drift =
    moved === null && progress === "settled"
      ? reviewDrift({ reviewedHead, reviewDiff, log })
      : null;

  return {
    overview,
    layers,
    comments,
    files,
    frozen,
    overviewModel,
    filePaths,
    figures,
    head,
    chapters,
    findings,
    pr,
    reviewedHead,
    moved,
    worktree,
    progress,
    drift,
    setActiveLayer,
    focusReference,
  };
}

type DocPageFrameProps = {
  page: DocPage;
  children: ReactNode;
  overlay?: ReactNode;
  banner?: ReactNode;
};

export function DocPageFrame({ page, children, overlay, banner }: DocPageFrameProps): ReactElement {
  const doc = useDocPosition(page);
  return (
    <div className="relative flex h-full flex-col bg-diff-surface">
      <div
        ref={doc.ref}
        onScroll={doc.onScroll}
        data-doc-page={page}
        tabIndex={-1}
        className="@container min-h-0 flex-1 overflow-y-auto outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
      >
        {banner}
        <div
          className={cn(
            "mx-auto max-w-3xl px-6 pb-28 select-text",
            banner === undefined || banner === null ? "pt-10 short:pt-5" : "pt-7 short:pt-4",
          )}
        >
          {children}
        </div>
      </div>
      {overlay}
    </div>
  );
}
