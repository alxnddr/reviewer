import type { RepoInfo } from "../../../../shared/git";
import type { Session, SessionId } from "../../../../shared/session";
import { NO_COLLAPSED_FILES, NO_READ_FILES } from "../../lib/read-progress";
import { discardsOf, NO_DISCARDS } from "../../../../shared/comment-discard";
import { NO_POSTING } from "../../lib/github-posting";
import { NO_HISTORY } from "../../lib/history";
import { NO_DOC_TOPS } from "../../lib/scroll";
import type { SessionSlice } from "./slice";

export const NO_OPEN_FINDINGS: ReadonlySet<string> = new Set();

export function createSessionSlice(
  { id, repo }: { id: SessionId; repo: RepoInfo },
  overrides?: Partial<SessionSlice>,
): SessionSlice {
  return {
    id,
    repo,
    log: null,
    branches: null,
    brush: null,
    head: null,
    base: null,
    selection: null,
    diff: { phase: "idle" },
    selectedFilePath: null,
    scrollTop: 0,
    commitSelection: null,
    comments: [],
    layers: [],
    overview: null,
    surface: "diff",
    reviewDiff: null,
    reviewSubrange: null,
    reviewOrigin: null,
    prHead: null,
    githubCheck: null,
    posting: NO_POSTING,
    activeLayerId: null,
    docTops: NO_DOC_TOPS,
    openFindings: NO_OPEN_FINDINGS,
    history: NO_HISTORY,
    docReturn: null,
    activeCommentId: null,
    pendingScroll: null,
    readFiles: NO_READ_FILES,
    collapsedFiles: NO_COLLAPSED_FILES,
    foldsSeeded: false,
    readTotal: 0,
    discards: NO_DISCARDS,
    reviewPath: null,
    needsDerive: true,
    requestTicket: 0,
    logTicket: 0,
    ...overrides,
  };
}

export function restoredSlice(session: Session): SessionSlice {
  return createSessionSlice(
    { id: session.id, repo: session.source.repo },
    {
      head: session.head,
      base: session.base,
      selectedFilePath: session.selectedFilePath,
      scrollTop: session.scrollTop,
      commitSelection: session.commitSelection,
      comments: session.comments,
      layers: session.layers,
      overview: session.overview,
      surface: session.overview === null ? "diff" : "summary",
      reviewDiff: session.reviewDiff,
      reviewSubrange: session.reviewSubrange,
      reviewOrigin: session.reviewOrigin,
      ...restoredProgress(session),
      reviewPath: session.reviewPath,
    },
  );
}

export function reseatedSlice(live: SessionSlice, session: Session): SessionSlice {
  if (
    live.reviewDiff?.kind === session.reviewDiff?.kind &&
    live.repo.path === session.source.repo.path
  ) {
    return live;
  }
  return {
    ...restoredSlice(session),
    comments: live.comments,
    layers: live.layers,
    overview: live.overview,
    surface: live.surface,
    activeLayerId: live.activeLayerId,
    docTops: live.docTops,
    openFindings: live.openFindings,
    history: live.history,
    docReturn: live.docReturn,
    selectedFilePath: live.selectedFilePath,
    readFiles: live.readFiles,
    collapsedFiles: live.collapsedFiles,
    foldsSeeded: live.foldsSeeded,
    readTotal: live.readTotal,
    discards: live.discards,
  };
}

function restoredProgress(
  session: Session,
): Pick<SessionSlice, "readFiles" | "collapsedFiles" | "foldsSeeded" | "readTotal" | "discards"> {
  return {
    readFiles: new Map(Object.entries(session.readFiles)),
    collapsedFiles: new Set(session.collapsedFiles),
    foldsSeeded: session.foldsSeeded,
    readTotal: session.readTotal,
    discards: discardsOf(session.resolvedComments),
  };
}
