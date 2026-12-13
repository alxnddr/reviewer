import type { RepoInfo } from "../../../../shared/git";
import type { Session, SessionId } from "../../../../shared/session";
import { NO_COLLAPSED_FILES, NO_READ_FILES } from "../../lib/read-progress";
import { NO_RESOLUTIONS } from "../../../../shared/comment-resolution";
import { NO_POSTING } from "../../lib/github-posting";
import { NO_HISTORY } from "../../lib/history";
import { NO_DOC_TOPS } from "../../lib/scroll";
import type { SessionSlice } from "./slice";

// The two ways a `SessionSlice` comes into being: from nothing (a repository the reader just
// opened) and from disk (a session main handed back). They sit together because the second is
// written as a set of named differences from the first, which is the only way the two stay
// honest about where they actually disagree.

/** No finding open on the Summary — one shared empty set, so a slice that has opened none
 * compares equal to another that has opened none. */
export const NO_OPEN_FINDINGS: ReadonlySet<string> = new Set();

/** The one `SessionSlice` literal there is: every slice in the app, in the preview harness and
 * in the tests is this shape with named differences layered over it.
 *
 * The defaults are a slice that has not done anything yet — nothing walked, nothing loaded,
 * nothing read, `needsDerive` set — which is exactly what a session restored from disk is
 * before its first activation. Everything else a caller wants is an override it has to write
 * down, which is the point: TypeScript catches a *missing* field, but a copy of the literal
 * whose default has quietly drifted from its neighbour's typechecks perfectly, and the two
 * copies this replaced already disagreed in four places with nothing anywhere saying why. */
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
    // Nothing fetched until a derive asks the review's repository (`readPrHead`).
    prHead: null,
    // Nothing asked of GitHub until a derive does (`checkGitHubDiff`).
    githubCheck: null,
    // Nothing known about GitHub until a derive asks main (`refreshPosted`).
    posting: NO_POSTING,
    activeLayerId: null,
    docTops: NO_DOC_TOPS,
    // Nothing opened on the Summary: every finding starts shut, on a restore too.
    openFindings: NO_OPEN_FINDINGS,
    // Nowhere been: a slice starts with both stacks empty, and so does a restored one — history
    // is in memory only (`lib/history.ts`).
    history: NO_HISTORY,
    docReturn: null,
    activeCommentId: null,
    pendingScroll: null,
    // A slice with no progress behind it has read nothing, and has no artifact to have read
    // it against.
    readFiles: NO_READ_FILES,
    collapsedFiles: NO_COLLAPSED_FILES,
    // Nothing folded, and nothing seeded: the first diff this slice loads is what decides
    // which files open as a header band (`lib/initial-folds.ts`).
    foldsSeeded: false,
    readTotal: 0,
    resolvedComments: NO_RESOLUTIONS,
    reviewPath: null,
    needsDerive: true,
    requestTicket: 0,
    logTicket: 0,
    ...overrides,
  };
}

/** A restored slice before first activation: inputs from disk, derived state absent — which is
 * the factory's own default, so this names only what the session carries. */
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
      // A review that carries an overview opens on its Summary: what it found is where the
      // review starts, and a restore (or a fresh open, which lands here too) should read the
      // same way as the first open did. A session with no overview restores straight onto its
      // diff, since both document pages are drawn from it.
      surface: session.overview === null ? "diff" : "summary",
      reviewDiff: session.reviewDiff,
      reviewSubrange: session.reviewSubrange,
      reviewOrigin: session.reviewOrigin,
      // Progress comes back with the session, unlike the soloed layer and the focused comment
      // beside it. Those are where the reader's attention was, which a relaunch is entitled to
      // reset; this is what they have already done, which it is not. A restored review still
      // opens on its Summary — but the Guide now shows how far in they are.
      ...restoredProgress(session),
      reviewPath: session.reviewPath,
    },
  );
}

/** A live slice checked against main's copy of its session on a re-list. Main is the only side
 * that moves a review's pin — Locate Repository…, or `rvw open --repo` on a tab already up — and
 * once it has, the slice's log, brush and diff all describe the old one, so the slice is rebuilt
 * from main's session and derives afresh. An unmoved slice is kept by identity, as every re-list
 * keeps it.
 *
 * A rebuilt slice still keeps what the reader did, which the renderer holds newer than main can:
 * a write-back is a debounce behind, so main's comments, marks and place in the tour may trail the
 * slice's. Only what belongs to the pin is taken from main. */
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
    resolvedComments: live.resolvedComments,
  };
}

/** The persisted wire shape back into what the app reads it as. The mirror of
 * `persistedSession`'s conversion (`lib/session-projection.ts`), and kept next to the one
 * place that builds a slice so neither can drift from the other. */
function restoredProgress(
  session: Session,
): Pick<
  SessionSlice,
  "readFiles" | "collapsedFiles" | "foldsSeeded" | "readTotal" | "resolvedComments"
> {
  return {
    readFiles: new Map(Object.entries(session.readFiles)),
    collapsedFiles: new Set(session.collapsedFiles),
    foldsSeeded: session.foldsSeeded,
    readTotal: session.readTotal,
    resolvedComments: new Map(Object.entries(session.resolvedComments)),
  };
}
