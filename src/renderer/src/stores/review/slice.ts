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
import type { SessionId } from "../../../../shared/session";
import { NO_FILES, soloedDiff, type SoloedDiff } from "../../lib/soloed-diff";
import type { ReadFiles } from "../../lib/read-progress";
import type { CommentResolutions } from "../../../../shared/comment-resolution";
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

// The shape every action in this directory is about, and the two combinators every one of
// them goes through to reach it. Nothing here is a zustand slice: it is what the slices in
// the sibling modules share, so none of them has to import another.

/** One open project's entire review state: keyed by the main-assigned session id so
 * it survives any number of tab switches untouched. */
export type SessionSlice = {
  id: SessionId;
  repo: RepoInfo;
  log: LogState | null;
  branches: BranchesState | null;
  brush: BrushRange | null;
  /** The branch whose commits the picker lists, or null for the checked-out one. */
  head: BranchName | null;
  /** What `head` is compared against, or null to list `head`'s own history. Set, the
   * log holds exactly what `head` adds over it — a pull request's commit list — and the
   * brush narrows within that. */
  base: BranchName | null;
  /** The one union driving the rendered diff; everything above is input to it. */
  selection: DiffSelection | null;
  diff: DiffState;
  /** Identity of the file the tree/keyboard focus points at; a `PatchFile.path`. */
  selectedFilePath: string | null;
  /** Carried for persistence; capture/restore mechanics live in the scroll layer. */
  scrollTop: number;
  /** The persistable commit-mode input: SHA-anchored, updated at commit points and
   * kept across mode switches and failed derivations so a write-back never
   * downgrades what main already holds (brush indices are never persisted). */
  commitSelection: CommitSelection | null;
  /** The imported review, carried through hydration and write-back verbatim so a
   * persisted update never wipes it. */
  comments: Comment[];
  layers: ReviewLayer[];
  /** The authored overview — what the Summary and the Guide both read — or null for a review
   * that carries none (and for every plain repo session). Carried through hydration and write-back verbatim, like the
   * comments/layers beside it, so a round-trip export re-emits it. */
  overview: ReviewOverview | null;
  /** Which page of the review is on screen: the Summary it opens on, the Guide (the author's
   * prose and the chapters), or the diff. One closed field rather than a flag per page, so "the
   * Summary is up" and "the Guide is up" can never both read true, and every reader of it — the
   * page pick in `App.tsx`, the moves below, `placeOf`, and `isDocument` and `listsFindings`,
   * which every other site that decides by page asks — is a switch the compiler holds to all
   * three.
   *
   * Derived view state exactly like `activeLayerId`: never persisted, and every move that targets
   * the diff (soloing a layer, focusing a comment, picking a file) sets it to `diff`. A restored
   * review session starts on `summary` whenever it has an overview to show (`restoredSlice`): the
   * review begins at what it found, not mid-diff. Invariant: a document page implies
   * `activeLayerId === null`, which makes the rail's selection unambiguous.
   *
   * A *location* field (`LocationKey`): written only through `navigate` and `travelTo` below,
   * which `setSlice`'s parameter type enforces. */
  surface: Surface;
  /** Where each document page was last scrolled to, as the page itself reported it
   * (`setDocTop`, debounced and flushed on unmount exactly like the diff pane's `scrollTop`).
   * Ephemeral, unlike that one: absent from `persistedSession`, so a relaunch opens each page at
   * its top. Before the document kept one, every way out unmounted it and every way back mounted
   * it at 0, and even `o`,`o` lost the reader's place. */
  docTops: DocTops;
  /** The findings open on the Summary page, by comment id. Session state rather than the
   * page's, so the page is its final height on the mount that serves a return: a Summary history
   * entry records the set beside its pixel, and Back puts it back in the write that owes the
   * pixel (`travelTo`), so the page mounts with the rows the pixel was measured on. In memory
   * only, like history: a closed tab drops it, and a relaunch opens them all shut. */
  openFindings: ReadonlySet<Comment["id"]>;
  /** Where the reader has been in this tab, and where Back left them able to go again: the
   * browser-style back and forward stacks (`lib/history.ts` holds the model and the argument).
   * Pushed by `navigate` on every step and moved by `travelTo`, nowhere else — a location field
   * like the two it records. Ephemeral and per session: a tab switched away from and back keeps
   * its history, a closed tab drops it with the slice, and a relaunch starts empty. */
  history: History;
  /** The place a document page owes the reader on its next mount, naming the page, or null
   * when none is owed. A request the mount serves rather than a value it watches, for
   * `pendingScroll`'s reason: opening a page *is* mounting it. Planned by `navigate` at the moment
   * of the open, because that is the last moment the soloed chapter is still known, or carried by
   * the history entry `travelTo` returns to.
   *
   * Spent by that page's next position report (`setDocTop`) rather than by a separate "served"
   * call: once the page has said where it is, that is the truth, and a bare remount (a tab
   * bounce) must restore it instead of replaying the request the page was last opened with. */
  docReturn: PageReturn | null;
  /** The review's pinned diff, or null for a plain repo session. When set,
   * it drives the rendered diff so the anchors place on their exact authored lines. A
   * `frozenPatch` pin renders its embedded diff verbatim (anchors resolve frozen); a
   * `refs` pin re-derives `base..head` from git. The selector only narrows within it via
   * `reviewSubrange`; only main moves it, when this machine gains or loses the repo and refs
   * (`pinReview`), so a reopened review lands back on the authored diff either way. Persisted. */
  reviewDiff: ReviewDiff | null;
  /** The subset of the review's `base..head` commits the reviewer narrowed to, or
   * null for the whole review. Layered over `reviewDiff`: null renders the pin (every
   * anchor places); non-null re-derives the diff of just those commits, so a comment
   * on a file the subset drops becomes unplaceable (surfaced, never lost). SHA-anchored
   * and persisted; only ever set on a refs review session, never a frozen one. */
  reviewSubrange: CommitSelection | null;
  /** The authored repo, refs, and patch this session was opened from: what the
   * round-trip export re-emits as the artifact's own `repo`/`base`/`head`. Stable — unlike
   * `reviewDiff` it is never cleared when the reviewer picks their own diff, so a
   * curated review still exports to its authored `base..head` after navigation.
   * Null for a plain repo session (nothing to export as a review). */
  reviewOrigin: ReviewOrigin | null;
  /** The pull request's head as last fetched into this review's repository — the sha
   * the pull request's ref (`pullRequestRef`) names there — or null: a review that names no pull request, one whose
   * repository has never fetched it, or one not yet derived. What Copy & open on GitHub
   * compares with `reviewedHead` to warn that the pull request has moved on
   * (`lib/github-links.ts`'s `prHeadDrift`).
   *
   * Derived, never persisted, the way `log` is: read when the session first derives
   * (`deriveSession`) and again after Review Pull Request… fetches (`refreshPullRequestHeads`),
   * which is the only thing in the app that moves the ref. Not re-read on a timer or a focus,
   * because nothing else changes it — a `git fetch` the reader runs by hand does not touch
   * `refs/rvw/`. */
  prHead: CommitSha | null;
  /** What GitHub said about the review's pull request (B4): its head, and — at the reviewed
   * commit — which comments its own diff leaves out, or why it could not be asked. Null until it
   * answers, and for a review that is not checked (`checkGitHubDiff` says which). Read by the
   * postable block's note and Copy & open on GitHub's tooltip (`lib/github-links.ts`).
   *
   * Derived, never persisted, like `prHead`: asked when the session first derives and again
   * after Review Pull Request… fetches (`refreshPullRequestHeads`), and never on a timer, a focus
   * or a tab switch — the unauthenticated limit is 60 requests an hour per network. Asked with
   * the reader's token for the owner when main holds one (a private repository then answers),
   * and asked again when one is added (`recheckWithToken`). */
  githubCheck: GitHubCheckState | null;
  /** Posting this review's comments to its pull request as pending review comments (Layer C):
   * where each comment stands on GitHub as main last said, the last post's outcome per comment, and the head-moved question while it is open
   * (`lib/github-posting.ts` has the shape and the rules).
   *
   * Derived and ephemeral, never persisted: what was posted is main's record (the review's
   * progress file), asked for when the session derives (`refreshPosted`). */
  posting: PostingState;
  /** The soloed layer, or null for the full diff. Derived view state: it
   * never persists (absent from `persistedSession`) and its setters schedule no
   * write-back, so layer navigation is additive over the session, never a
   * mutation of `selection`/`selectedFilePath`/`scrollTop`. A location field, like
   * `surface`. */
  activeLayerId: string | null;
  /** The comment the reviewer is stepping through / has focused, or null. Derived
   * view state exactly like `activeLayerId`: never persisted (absent from
   * `persistedSession`) and its setters schedule no write-back, so comment
   * navigation is additive over the session and a relaunch always starts clean.
   * The one source the sidebar list, the floating counter, and `DiffView`'s
   * scroll-to-comment all read. */
  activeCommentId: string | null;
  /** The jump the diff surface still owes the reader, or null once it has been performed:
   * a focused comment, or one line of one file that a prose reference's chip asked for.
   * Separate from `activeCommentId` because the two answer different questions — *which*
   * comment is focused (the ring, the counter) versus whether moving the viewport is still
   * an *unmet request* — and only the second survives the surface not being mounted.
   *
   * That is the whole reason it exists: a document page replaces the diff pane, so clicking
   * a comment from the page sets the focus in the same commit the surface *mounts*, where
   * `DiffView`'s "did the focused comment change" compare has nothing to compare against
   * and stands down — the reader landed on the file's first line with the card far below.
   * A request that is consumed rather than diffed is true on that mount and false on a
   * bare remount (a tab bounce), which is exactly the distinction the old ref-compare was
   * reaching for and could not make. A reference chip lives on that same page, which is why
   * it takes the same route rather than a second one (`lib/scroll.ts`'s `PendingScroll`
   * says why the three are one field), and so does the plainest jump of all — picking a
   * file, which reaches the Guide as a chapter's file row and a bare-path reference. Write it
   * through `commentFocus`, `fileFocus` or `lineFocus` and clear it through `scrollServed`;
   * never persisted, like the focus itself. */
  pendingScroll: PendingScroll | null;
  /** How much of the diff the reader has been through: each read file's path against the
   * signature of the content they read (see `lib/read-progress.ts`).
   *
   * Persisted, unlike the derived view state above it, and it is the one piece of session
   * state that persists *twice*: into the session, so a reload or a relaunch restores every
   * open tab, and — for a review session — into the artifact's own progress record, so
   * closing the tab and reopening the review later resumes rather than restarts. Main owns
   * the mirroring; from here it is one write-back like any other. Never part of the exported
   * artifact, though: progress is one person's place in the reading, not something the
   * review claims about itself. */
  readFiles: ReadFiles;
  /** Files the code view is showing as a header band only, body folded away. Persisted
   * alongside `readFiles`, and deliberately *not* derived from it: marking a file read folds
   * it, so what is still owed rises up the pane, but the header stays a disclosure — a
   * finished file opens back up in one click and stays open. Restoring the marks without the
   * folds would reopen every file the reader had already put away, which is why it travels
   * with them rather than starting empty.
   *
   * **The folds are the reader's, and nothing springs shut on them.** That rule is about
   * *time*: no file ever closes under someone who is reading it. A fold happens because they
   * made a gesture — the disclosure, or marking read — and it is theirs from then on.
   *
   * There is exactly one other way a path lands in here, and it does not break that rule:
   * the **initial seed**, written once when a session first loads a diff, before the reader
   * has looked at anything. Two sources feed it (`lib/initial-folds.ts`): the files the
   * heuristic reads as machine-written — lockfiles, generated output, source maps, minified
   * bundles — and the files owned only by layers whose author marked them `skim`. Both are
   * the same claim: this is not prose anyone wrote, so it opens the way a finished file
   * does, as a header band one click from its contents.
   *
   * What makes it a seed rather than a spring is `foldsSeeded` below: it happens once per
   * review, and a file the reader opens back up stays open — through a reload, a relaunch,
   * and a tab closed and reopened. If you find yourself wanting to re-run the seed on a
   * later diff load, that is the spring this paragraph exists to forbid. */
  collapsedFiles: ReadonlySet<string>;
  /** Whether this session has already been through that seed. Persisted with the folds it
   * guards (`shared/review-progress.ts` states why it lives on `ReadProgress`), false for a
   * session that has never loaded a diff — including every session written before the seed
   * existed, which gets its folds once, on the next load. */
  foldsSeeded: boolean;
  /** What the reader decided about each finding: `commentFingerprint` → one of the three
   * words the fix prompt asks an agent to report back (`shared/comment-resolution.ts`).
   *
   * Persisted beside `readFiles`, through the same write-back and into the same two scopes,
   * because it is the same kind of state: what one person has done with this review, never
   * what the review claims about itself. Keyed by fingerprint rather than by `comment.id`
   * precisely so it survives the re-import that mints new ids — which is the only reason it
   * is worth persisting at all. */
  resolvedComments: CommentResolutions;
  /** The review (folder, zip or JSON) this session was opened from, or null for a plain repo session.
   * Identity only — never rendered, never exported. It is what makes "this review is already
   * open" and "this review's progress lives here" one question with one answer. */
  reviewPath: string | null;
  /** The denominator of the marks as last persisted — how many files the diff held. Carried
   * rather than derived because it is only ever *read* by surfaces with no diff in hand (the
   * recents rows, the start screen), and only ever *written* from a loaded one: whenever this
   * session persists with its diff loaded, the live count replaces it. Between those, it
   * holds the last honest answer rather than decaying to zero. */
  readTotal: number;
  /** True from hydration until first activation derives log/branches/diff; a
   * derived slice is never re-derived, so switching back costs zero bridge calls. */
  needsDerive: boolean;
  /** Monotonic per-slice ticket guarding diff responses only: one is applied only
   * if the slice still exists and no newer action in the same session superseded
   * it, so a late response mutates its originating slice or nothing — never
   * another session. Derivation fetches are deliberately outside it (they guard
   * on slice existence), so user actions can never discard a derive in flight. */
  requestTicket: number;
  /** The same discipline for the picker's log re-walks, counted apart from the diff's
   * because the two go stale independently: a brush commit supersedes an in-flight diff
   * without saying anything about the walk still on its way back. Comparing endpoints is
   * not enough on its own — `setHead` A → B → A, faster than git answers, leaves two walks
   * whose endpoints both match the pair now on screen, and the older one would win by
   * resolving last. Derivation's log fetch is outside this one too, for the same reason. */
  logTicket: number;
};

/** The lookup seam component selectors go through; the full store state satisfies it. */
export type SessionsView = Pick<ReviewState, "sessions" | "activeSessionId">;

export function selectActiveSlice(state: SessionsView): SessionSlice | null {
  return state.activeSessionId === null ? null : (state.sessions[state.activeSessionId] ?? null);
}

/** Moving the comment focus, as one value. Every site that changes which comment is
 * focused — walkthrough's focus/clear, a discard that takes the focused one, plain file
 * navigation dismissing the step-through — writes this rather than the two fields, so the
 * surface can never be left owing a scroll to a comment nothing is focused on. Spelling
 * out `pendingScroll` at a call site is the one thing that would reintroduce that
 * bug, so no call site does; the sole exception is `scrollServed`, which clears the
 * request *because* the scroll happened and must leave the focus standing. */
export function commentFocus(
  commentId: string | null,
): Pick<SessionSlice, "activeCommentId" | "pendingScroll"> {
  return {
    activeCommentId: commentId,
    pendingScroll: commentId === null ? null : { kind: "comment", commentId },
  };
}

/** The same pair from the other side: the surface owes a jump to a *place*, and nothing is
 * focused — a prose reference is a location, not a finding, so leaving a comment's ring and
 * counter up while the viewport moves somewhere else would be a lie about where the reader
 * is. A helper for the same reason `commentFocus` is one: the two fields move together or
 * the pair goes inconsistent, and this is the only other site that moves them. */
export function lineFocus(
  target: LineTarget,
): Pick<SessionSlice, "activeCommentId" | "pendingScroll"> {
  return { activeCommentId: null, pendingScroll: { kind: "line", ...target } };
}

/** The third mover of the pair, and the coarsest: the reader picked a whole *file* — a rail
 * row, a chapter's file row, a bare-path reference, j/k, ⇧R. Nothing is focused, for
 * `lineFocus`'s reason, and the scroll is a *request* rather than something the surface
 * watches for, because from a document page the click that picks the file is the click that
 * mounts the surface — where a watch has nothing to compare against, and the session's
 * recorded scroll position used to win the mount instead.
 *
 * Every gesture above writes this, including the ones that would also work through the
 * surface's own compare: one spelling for "the reader picked a file", so the doc's rows and
 * the rail's rows cannot come to differ about whether picking one scrolls. A fresh object
 * each time is deliberate — re-picking the file already selected is a request to go back to
 * it, exactly as re-focusing the focused comment re-centres it. */
export function fileFocus(path: string): Pick<SessionSlice, "activeCommentId" | "pendingScroll"> {
  return { activeCommentId: null, pendingScroll: { kind: "file", path } };
}

/** The Summary's mover of the pair: a row focused on the page, by `N`/`P`, a click or Tab, or
 * restored by Back. The page is no diff, so it owes no jump — the row is on screen, and the page
 * scrolls it into view itself — and any jump still owed to the diff is dropped with the focus it
 * was for: a request left standing would be served the next time the diff mounts, landing the
 * reader on a card they had walked past on the Summary. */
export function rowFocus(
  commentId: string | null,
): Pick<SessionSlice, "activeCommentId" | "pendingScroll"> {
  return { activeCommentId: commentId, pendingScroll: null };
}

/** The fifth mover of the focus pair, and the only one the reader does not aim: going back or
 * forward to a place on the diff. The focus comes back as it was — the comment that was ringed
 * is ringed again, so a walk through the findings interrupted by a reference resumes where it
 * stood — and the scroll is the place's own anchor rather than the comment's line, because the
 * reader had scrolled off the card before they left, and where they *were* is what Back means.
 * With no anchor (the pane had not laid out) the focused file stands in, as a picked file does. */
export function placeFocus(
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

// ── Location ────────────────────────────────────────────────────────────────────────────
//
// Where the reader is — which surface, which chapter — and how they got there. Three fields
// (`LocationKey`), and the rule that keeps them honest is that nothing writes them except the
// two functions below: `navigate`, for every move the reader makes, and `travelTo`, for Back and
// Forward. That is what makes history total. An action that set `activeLayerId` by hand would
// typecheck, pass every test about where it lands, and silently never record a step, so Back
// would skip the place the reader was standing in. The overview's old *trip* held the same rule
// for one field — `leaveDoc` was the only spelling of closing the document — and this carries it
// over to a model with more fields to forget.
//
// Enforced by the compiler first: `setSlice` takes a `SliceWrite`, which has no location keys,
// and the writer that does — `moveSlice` — takes only a `Move`, which only these two functions
// mint. `navigation.test.ts` is the backstop against the source, for the cast that would get
// round both.

/** The three pages of a review. The two that are documents are `lib/scroll.ts`'s `DocPage`,
 * named there beside the scroll mechanism they share. */
export type Surface = DocPage | "diff";

// The questions several sites ask of a page, each answered once, by a switch with no `default:`,
// so a fourth page does not compile until it says where it stands on each. An equality test at
// the site (`surface !== "diff"`) would have decided for it silently: a new page would walk the
// chapters like a document and take `n` as the diff's comment walk without anyone choosing that.

/** Whether the page is a document (the Summary, the Guide), which stands in for the diff pane
 * rather than showing it: the rail selects no chapter on one, the chapter chevrons enter the first
 * chapter from one, and leaving one for the full diff (`closePage`) is a move. */
export function isDocument(surface: Surface): boolean {
  switch (surface) {
    case "summary":
    case "guide":
      return true;
    case "diff":
      return false;
  }
}

/** Whether the page lists the findings as rows of its own (the Summary): there `N`/`P` move its
 * focused row and the reader stays put, ⏎ opens or shuts that row, and a row can take the focus.
 * Everywhere else `N`/`P` walk the diff's comments, leaving a page for the card. */
export function listsFindings(surface: Surface): boolean {
  switch (surface) {
    case "summary":
      return true;
    case "guide":
    case "diff":
      return false;
  }
}

/** The fields a move writes and an ordinary write may not. */
export type LocationKey = "surface" | "activeLayerId" | "history";

/** Every slice write that is not a move: anything but the location. */
export type SliceWrite = Partial<Omit<SessionSlice, LocationKey>>;

/** Where a move goes. The diff names its chapter — null for the full diff — and nothing else: the
 * file, the focus and the scroll request a move also carries ride beside it as a `SliceWrite`,
 * because they are what the gesture was *about*, and the location is only what it changed. */
export type Destination =
  | { surface: "summary" }
  | { surface: "guide" }
  | { surface: "diff"; layerId: string | null };

/** A move to a document page. Built here rather than spelled at each call site, with
 * `toDiff` beside it, so no store module but this one writes a `surface:` key: that spelling is
 * what `navigation.test.ts` reads as a location write. */
export function toPage(page: DocPage): Destination {
  return { surface: page };
}

/** A move to the diff, on a chapter or (null) the full diff. */
export function toDiff(layerId: string | null): Destination {
  return { surface: "diff", layerId };
}

/** Whether a move is a step in history. A *jump* always is — a rail row, a chapter link, a
 * reference followed, a file picked, a page opened. A *walk* is the reader moving through
 * the review in order (j/k, n/p, ⇧R, the chapter chevrons), and is a step only when it changes
 * the surface or the soloed chapter: `j` inside one chapter is reading, like a scroll, and fifty
 * of them would bury the place the reader actually came from; `j` from a document page leaves
 * it, and Back has to be able to return there. */
export type NavigationKind = "jump" | "walk";

declare const MOVE: unique symbol;

/** A location write, as only `navigate` and `travelTo` can make one. The brand is type-level
 * only — nothing at runtime carries it — and is what keeps `moveSlice` from accepting a literal. */
export type Move = { readonly [MOVE]: true; readonly fields: Partial<SessionSlice> };

function move(fields: Partial<SessionSlice>): Move {
  return { fields } as Move;
}

/** Every move the reader makes, as one value: the location it leaves the slice in, the step it
 * records, and — for a document page — where the page will open.
 *
 * `here` is where the reader stands at the moment of the move, scroll included, which the
 * caller gets from `get().herePlace(slice)` (`history.ts` — only the store can ask the mounted
 * surface). Read before the write, because the write is what unmounts the surface that knows.
 *
 * A document page is a stop, not an overlay: opening one clears the solo rather than hiding it,
 * so the rail has exactly one selected row and nothing remembered surprises the reader when they
 * come back down into the diff. Its landing is planned here, *from the slice as it stands*,
 * because the solo this clears is what `planDocReturn` reads for the Guide — written out at each
 * call site, the natural order is to clear first and ask afterwards. */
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

/** Back or Forward, as one value, or null when there is nowhere to go. Restores the place the
 * entry recorded — a document page at its exact pixel, or the diff's chapter, file, focus and
 * anchor — and pushes nothing: the stacks moving is the whole of it (`lib/history.ts`'s
 * `travel`). */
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

/** The rows a Summary entry recorded as open, put back with the position they were measured
 * on, in the same write — the page then mounts at that height. A row whose finding was deleted
 * since has nothing to draw and is dropped. A set holding what the slice already holds is the
 * slice's own, so the no-op guard in `writeSlice` sees no change and nothing re-renders. */
function restoredOpenRows(
  slice: SessionSlice,
  recorded: ReadonlySet<Comment["id"]>,
): ReadonlySet<Comment["id"]> {
  const ids = new Set(slice.comments.map((comment) => comment.id));
  const open = new Set([...recorded].filter((id) => ids.has(id)));
  return sameMembers(open, slice.openFindings) ? slice.openFindings : open;
}

/** The slice's soloed diff: the authored layers plus the inferred "not covered by layers"
 * layer, the active one resolved against that list, and the file subset a solo leaves. The
 * synthetic layer is never persisted (it stays out of `slice.layers`), only ever reachable
 * through the ephemeral `activeLayerId`. An unloaded diff has no universe, so it degrades
 * to the authored layers over an empty file set.
 *
 * Navigation, soloing and every surface read this one derivation
 * (`lib/soloed-diff.ts`), which memoises on the identities `slice` holds — so an action
 * that fires per keypress costs a lookup, not a walk of the diff. */
export function sliceSolo(slice: SessionSlice): SoloedDiff {
  const files = slice.diff.phase === "loaded" ? slice.diff.files : NO_FILES;
  return soloedDiff(files, slice.layers, slice.activeLayerId);
}

/** A stable empty layer list, so the sessionless case below hits one cache entry rather
 * than keying a new one per call. */
const NO_LAYERS: readonly ReviewLayer[] = [];

/** The same derivation for the active session, for the components that render it — one
 * cached object, so subscribing to it is a reference check and never a re-render on its
 * own. Sessionless (no slice) reads as an empty diff with no layers. */
export function selectSoloedDiff(state: SessionsView): SoloedDiff {
  const slice = selectActiveSlice(state);
  return slice === null ? soloedDiff(NO_FILES, NO_LAYERS, null) : sliceSolo(slice);
}

export type Setter = (partial: Partial<ReviewState>) => void;
export type Getter = () => ReviewState;

/** Every slice write funnels through here: a slice deleted mid-flight (tab close)
 * silently absorbs the write instead of resurrecting itself.
 *
 * It also carries the no-op guard structurally, so no call site is required to have its
 * own: a `partial` that changes nothing (every key already `Object.is`-equal to the slice's
 * current value) skips the `set` entirely — the same contract `applyRead`, `previewBrush`
 * and `setFileCollapsed` each also check by hand before calling in, which this reinforces
 * rather than conflicts with. Without it, every write here — including `setScrollTop` and
 * `selectFile`, which write unconditionally — reallocated the whole `sessions` record,
 * which is what turned a `j`/`k` at the end of a file list, or a brush drag's 60 Hz of
 * `previewBrush` calls, into a `sessions` identity change on every tick and re-rendered
 * every subscriber of the whole record (see `TabBar`).
 *
 * It answers whether it wrote, which is what a caller whose *follow-up* work rides on the
 * write needs — `applyRead` schedules the session write-back only when something moved, and
 * asking here is how it avoids keeping a second copy of this comparison that a later field
 * added to its patch would silently fall out of. Callers with nothing to do afterwards
 * ignore it. */
export function setSlice(
  set: Setter,
  get: Getter,
  sessionId: SessionId,
  partial: SliceWrite,
): boolean {
  return writeSlice(set, get, sessionId, partial);
}

/** `setSlice` for a move: the location a `Move` carries, plus whatever the gesture was about
 * (`also` — the file, the focus, the scroll request, a read mark), as one write and one render.
 * The only writer of a `LocationKey`. Answers whether it wrote, like `setSlice`. */
export function moveSlice(
  set: Setter,
  get: Getter,
  sessionId: SessionId,
  { fields }: Move,
  also?: SliceWrite,
): boolean {
  return writeSlice(set, get, sessionId, { ...also, ...fields });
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
  if (keys.every((key) => Object.is(slice[key], partial[key]))) {
    return false;
  }
  set({ sessions: { ...sessions, [sessionId]: { ...slice, ...partial } } });
  return true;
}

/** The resolve-and-guard every session action opens with, stated once: default to the session
 * on screen, and do nothing at all when there is none or when the id names no slice.
 *
 * Both halves are the same fact — an action is always *about* a slice, and a caller that passes
 * no id means "the one the reader is looking at". Silence is the right answer to both misses:
 * menu commands and keyboard accelerators fire whether or not a session is open, and a tab
 * closed between the gesture and the call must absorb the write rather than resurrect itself
 * (the same contract `setSlice` carries for the write itself).
 *
 * The callback's result comes back, or `undefined` when it never ran — which is what lets the
 * clipboard actions, the only ones that answer anything, say `?? false` in one place each. */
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
