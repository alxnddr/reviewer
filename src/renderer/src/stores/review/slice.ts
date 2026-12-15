import type {
  BranchName,
  CommitSelection,
  CommitSha,
  DiffSelection,
  RepoInfo,
} from "../../../../shared/git";
import type {
  Comment,
  ReviewDiff,
  ReviewLayer,
  ReviewOrigin,
  ReviewOverview,
} from "../../../../shared/review";
import type { PullRequest } from "../../../../shared/pull-request";
import type { SessionId } from "../../../../shared/session";
import { NO_FILES, soloedDiff, type SoloedDiff } from "../../lib/soloed-diff";
import type { ReadFiles } from "../../lib/read-progress";
import type { CommentDiscards } from "../../../../shared/comment-discard";
import type { BrushRange } from "../../lib/selection";
import {
  docPosition,
  planDocReturn,
  type DocPage,
  type DocTops,
  type LineTarget,
  type PageReturn,
  type PendingScroll,
} from "../../lib/scroll";
import {
  recordStep,
  sameMembers,
  travel,
  type History,
  type HistoryDirection,
  type Place,
} from "../../lib/history";
import type { BranchesState, DiffState, LogState } from "../../lib/load-state";
import type { GitHubCheckState } from "../../lib/github-links";
import type { PostingState } from "../../lib/github-posting";
import type { ReviewState } from "./state";

export type SessionSlice = {
  id: SessionId;
  repo: RepoInfo;
  log: LogState | null;
  branches: BranchesState | null;
  brush: BrushRange | null;
  head: BranchName | null;
  base: BranchName | null;
  selection: DiffSelection | null;
  diff: DiffState;
  selectedFilePath: string | null;
  scrollTop: number;
  commitSelection: CommitSelection | null;
  comments: Comment[];
  layers: ReviewLayer[];
  overview: ReviewOverview | null;
  surface: Surface;
  docTops: DocTops;
  openFindings: ReadonlySet<Comment["id"]>;
  history: History;
  docReturn: PageReturn | null;
  reviewDiff: ReviewDiff | null;
  reviewSubrange: CommitSelection | null;
  reviewOrigin: ReviewOrigin | null;
  prHead: CommitSha | null;
  githubCheck: GitHubCheckState | null;
  posting: PostingState;
  activeLayerId: string | null;
  activeCommentId: string | null;
  pendingScroll: PendingScroll | null;
  readFiles: ReadFiles;
  // Seeded once (foldsSeeded): a re-seed on a later load would close files the reader reopened.
  collapsedFiles: ReadonlySet<string>;
  foldsSeeded: boolean;
  discards: CommentDiscards;
  reviewPath: string | null;
  readTotal: number;
  needsDerive: boolean;
  // Guards diff responses only; derivation checks slice existence so user actions never discard it.
  requestTicket: number;
  // Separate from requestTicket: setHead A→B→A leaves two walks whose endpoints both match.
  logTicket: number;
};

export type SessionsView = Pick<ReviewState, "sessions" | "activeSessionId">;

export function selectActiveSlice(state: SessionsView): SessionSlice | null {
  return state.activeSessionId === null ? null : (state.sessions[state.activeSessionId] ?? null);
}

// A stable empty array: a fresh [] from a selector re-renders in a loop.
const NO_COMMENTS: Comment[] = [];

export function selectActiveComments(state: SessionsView): Comment[] {
  return selectActiveSlice(state)?.comments ?? NO_COMMENTS;
}

export function selectActivePr(state: SessionsView): PullRequest | null {
  return selectActiveSlice(state)?.reviewOrigin?.pr ?? null;
}

export function selectActiveFrozen(state: SessionsView): boolean {
  return selectActiveSlice(state)?.reviewDiff?.kind === "frozenPatch";
}

export function commentFocus(
  commentId: string | null,
): Pick<SessionSlice, "activeCommentId" | "pendingScroll"> {
  return {
    activeCommentId: commentId,
    pendingScroll: commentId === null ? null : { kind: "comment", commentId },
  };
}

export function lineFocus(
  target: LineTarget,
): Pick<SessionSlice, "activeCommentId" | "pendingScroll"> {
  return { activeCommentId: null, pendingScroll: { kind: "line", ...target } };
}

export function fileFocus(path: string): Pick<SessionSlice, "activeCommentId" | "pendingScroll"> {
  return { activeCommentId: null, pendingScroll: { kind: "file", path } };
}

export function rowFocus(
  commentId: string | null,
): Pick<SessionSlice, "activeCommentId" | "pendingScroll"> {
  return { activeCommentId: commentId, pendingScroll: null };
}

function placeFocus(
  place: Extract<Place, { kind: "diff" }>,
): Pick<SessionSlice, "activeCommentId" | "pendingScroll"> {
  return {
    activeCommentId: place.commentId,
    pendingScroll: placeScroll(place),
  };
}

function placeScroll(place: Extract<Place, { kind: "diff" }>): PendingScroll | null {
  if (place.anchor !== null) {
    return { kind: "anchor", ...place.anchor };
  }
  return place.filePath === null ? null : { kind: "file", path: place.filePath };
}

export type Surface = DocPage | "diff";

export function isDocument(surface: Surface): boolean {
  switch (surface) {
    case "summary":
    case "guide":
      return true;
    case "diff":
      return false;
  }
}

export function listsFindings(surface: Surface): boolean {
  switch (surface) {
    case "summary":
      return true;
    case "guide":
    case "diff":
      return false;
  }
}

type LocationKey = "surface" | "activeLayerId" | "history";

export type SliceWrite = Partial<Omit<SessionSlice, LocationKey>>;

export type Destination =
  | { surface: "summary" }
  | { surface: "guide" }
  | { surface: "diff"; layerId: string | null };

export function toPage(page: DocPage): Destination {
  return { surface: page };
}

export function toDiff(layerId: string | null): Destination {
  return { surface: "diff", layerId };
}

export type NavigationKind = "jump" | "walk";

declare const MOVE: unique symbol;

export type Move = { readonly [MOVE]: true; readonly fields: Partial<SessionSlice> };

function move(fields: Partial<SessionSlice>): Move {
  return { fields } as Move;
}

export function navigate(
  slice: SessionSlice,
  here: Place,
  to: Destination,
  kind: NavigationKind,
): Move {
  const changesPlace =
    to.surface !== slice.surface || (to.surface === "diff" && to.layerId !== slice.activeLayerId);
  const history = kind === "jump" || changesPlace ? recordStep(slice.history, here) : slice.history;
  switch (to.surface) {
    case "summary":
    case "guide":
      return move({
        surface: to.surface,
        activeLayerId: null,
        history,
        docReturn: planDocReturn(to.surface, slice.docTops, slice.activeLayerId),
      });
    case "diff":
      return move({ surface: "diff", activeLayerId: to.layerId, history });
  }
}

export function travelTo(
  slice: SessionSlice,
  here: Place,
  direction: HistoryDirection,
): Move | null {
  const travelled = travel(slice.history, here, direction);
  if (travelled === null) {
    return null;
  }
  const { history, to } = travelled;
  switch (to.kind) {
    case "summary":
      return move({
        surface: "summary",
        activeLayerId: null,
        history,
        docReturn: { page: "summary", to: docPosition(to.top) },
        openFindings: restoredOpenRows(slice, to.openFindings),
        ...rowFocus(to.commentId),
      });
    case "guide":
      return move({
        surface: "guide",
        activeLayerId: null,
        history,
        docReturn: { page: "guide", to: docPosition(to.top) },
      });
    case "diff":
      return move({
        surface: "diff",
        activeLayerId: to.layerId,
        history,
        selectedFilePath: to.filePath ?? slice.selectedFilePath,
        ...placeFocus(to),
      });
  }
}

function restoredOpenRows(
  slice: SessionSlice,
  recorded: ReadonlySet<Comment["id"]>,
): ReadonlySet<Comment["id"]> {
  const ids = new Set(slice.comments.map((comment) => comment.id));
  const open = new Set([...recorded].filter((id) => ids.has(id)));
  return sameMembers(open, slice.openFindings) ? slice.openFindings : open;
}

export function sliceSolo(slice: SessionSlice): SoloedDiff {
  const files = slice.diff.phase === "loaded" ? slice.diff.files : NO_FILES;
  return soloedDiff(files, slice.layers, slice.activeLayerId);
}

const NO_LAYERS: readonly ReviewLayer[] = [];

export function selectSoloedDiff(state: SessionsView): SoloedDiff {
  const slice = selectActiveSlice(state);
  return slice === null ? soloedDiff(NO_FILES, NO_LAYERS, null) : sliceSolo(slice);
}

export type Setter = (partial: Partial<ReviewState>) => void;
export type Getter = () => ReviewState;

export function setSlice(
  set: Setter,
  get: Getter,
  sessionId: SessionId,
  partial: SliceWrite,
): boolean {
  return writeSlice(set, get, sessionId, partial);
}

export function moveSlice(
  set: Setter,
  get: Getter,
  sessionId: SessionId,
  { fields }: Move,
): boolean {
  return writeSlice(set, get, sessionId, fields);
}

export function withWrite(step: Move, also: SliceWrite | undefined): Move {
  return move({ ...also, ...step.fields });
}

function writeSlice(
  set: Setter,
  get: Getter,
  sessionId: SessionId,
  partial: Partial<SessionSlice>,
): boolean {
  const sessions = get().sessions;
  const slice = sessions[sessionId];
  if (slice === undefined) {
    return false;
  }
  const keys = Object.keys(partial) as (keyof SessionSlice)[];
  // A new sessions record re-renders every subscriber (60 Hz on a brush drag).
  if (keys.every((key) => Object.is(slice[key], partial[key]))) {
    return false;
  }
  set({ sessions: { ...sessions, [sessionId]: { ...slice, ...partial } } });
  return true;
}

export function withSlice<T>(
  get: Getter,
  sessionId: SessionId | undefined,
  fn: (slice: SessionSlice, id: SessionId) => T,
): T | undefined {
  const id = sessionId ?? get().activeSessionId;
  if (id === null) {
    return;
  }
  const slice = get().sessions[id];
  if (slice === undefined) {
    return;
  }
  return fn(slice, id);
}
