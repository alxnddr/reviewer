import { useEffect, useRef, type ReactElement } from "react";
import { AppShell } from "@/components/AppShell";
import { CliBanner } from "@/components/CliBanner";
import { DiffScreen } from "@/components/DiffScreen";
import { DiffWorkerPool } from "@/components/DiffWorkerPool";
import {
  EditorOpenFailureBanner,
  OpenFailureBanner,
  ReviewExportFailureBanner,
  ReviewOpenFailureBanner,
} from "@/components/FailureBanner";
import { ReviewDropZone } from "@/components/ReviewDropZone";
import { GuideScreen } from "@/components/GuideScreen";
import { SummaryScreen } from "@/components/SummaryScreen";
import { HeadMovedDialog } from "@/components/GitHubPosting";
import { PostSheet } from "@/components/PostSheet";
import { openActiveOnGitHub } from "@/components/OpenOnGitHub";
import { PullRequestDialog } from "@/components/PullRequestDialog";
import { RecentReviews } from "@/components/RecentReviews";
import { SettingsDialog } from "@/components/SettingsDialog";
import { ShortcutsDialog } from "@/components/ShortcutsDialog";
import { Sidebar } from "@/components/Sidebar";
import { SidebarNav } from "@/components/SidebarNav";
import { StartScreen } from "@/components/StartScreen";
import { editorRequestFor } from "@/lib/editor-target";
import { nextRegion, visibleRegions } from "@/lib/focus-regions";
import { shouldRefreshOnFocus, shouldRefreshQueueOnFocus } from "@/lib/focus-refresh";
import { readerFor } from "@/lib/github-connection";
import { startStopFor } from "@/lib/queue-watch-visit";
import { rereadGitHubSignIn } from "@/lib/github-recheck";
import {
  answersEnter,
  isEditable,
  keyTarget,
  modalOpen,
  shortcutBlocked,
} from "@/lib/shortcut-guard";
import { useAgentCommandStore } from "@/stores/agent-command";
import { useEditorStore } from "@/stores/editor";
import { useGitHubStore } from "@/stores/github";
import { factsKey, usePullRequestFactsStore } from "@/stores/pull-request-facts";
import { useOnboardingStore } from "@/stores/onboarding";
import { usePullRequestStore } from "@/stores/pull-request";
import { useQueueWatchStore } from "@/stores/queue-watch";
import { useRecentReviewsStore } from "@/stores/recent-reviews";
import { useReviewQueueStore } from "@/stores/review-queue";
import { useSettingsStore } from "@/stores/settings";
import { selectActiveSlice, useReviewStore } from "@/stores/review";
import { listsFindings, type Surface } from "@/stores/review/slice";
import type { DocPage } from "@/lib/scroll";
import { useUiPrefsStore } from "@/stores/ui-prefs";

/** `o` toggles the Summary and `⇧O` the Guide, from anywhere in a review — into the page from
 * the diff or from the other page, and back out to the full diff from inside it. Mounted at the
 * app level (not in any one screen) because it has to work on every side of the switch. Guarded
 * like the other single-letter shortcuts (j/k, n/p) through the one shared rule: never inside a
 * text field, never with a modifier, never behind an open sheet — Shift excepted, which is the
 * key's second page, as ⇧R is r's second gesture. */
function pageForKey(key: string): DocPage | null {
  switch (key) {
    case "o":
      return "summary";
    case "O":
      return "guide";
    default:
      return null;
  }
}

function usePageShortcuts(): void {
  const hasOverview = useReviewStore((state) => selectActiveSlice(state)?.overview != null);
  const surface = useReviewStore((state) => selectActiveSlice(state)?.surface ?? "diff");
  const openPage = useReviewStore((state) => state.openPage);
  const closePage = useReviewStore((state) => state.closePage);

  useEffect(() => {
    if (!hasOverview) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      const page = pageForKey(event.key);
      if (page === null || shortcutBlocked(event)) {
        return;
      }
      event.preventDefault();
      if (surface === page) {
        closePage();
      } else {
        openPage(page);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [hasOverview, surface, openPage, closePage]);
}

/** j/k step the focused file, n/p walk the comments (on the Summary, its rows), ⏎ opens the
 * Summary's focused row, Escape ends the walk, r marks the focused
 * file read and ⇧R marks it and moves on to the next unread one, e opens the focused file (or
 * the focused comment's line) in the chosen editor, g and ⇧G open the pull request and the
 * focused file in it on GitHub — the review's whole letter vocabulary, all of it acting on the
 * session rather than on whatever is painted.
 *
 * They live here, beside `o` and F6, rather than in DiffScreen, which is where they used to be
 * and where they were only half true: DiffScreen is unmounted the whole time a page (the Summary, the Guide) is
 * up, so every one of these keys was silently dead there — including the ones whose store
 * action leaves the page as its first move, which is exactly what a reader pressing `j` in there
 * means by it. The sheet says single keys work anywhere, and now they do; the actions already
 * no-op with no session and no loaded diff, so nothing has to check where it is. */
function useReviewShortcuts(): void {
  const selectAdjacentFile = useReviewStore((state) => state.selectAdjacentFile);
  const stepComment = useReviewStore((state) => state.stepComment);
  const stepFinding = useReviewStore((state) => state.stepFinding);
  const toggleFinding = useReviewStore((state) => state.toggleFinding);
  const clearActiveComment = useReviewStore((state) => state.clearActiveComment);
  const toggleFileRead = useReviewStore((state) => state.toggleFileRead);
  const markFileReadAndAdvance = useReviewStore((state) => state.markFileReadAndAdvance);
  const openInEditor = useEditorStore((state) => state.open);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (shortcutBlocked(event)) {
        return;
      }
      switch (event.key) {
        // Read at the press rather than subscribed: the target depends on four fields of the
        // active slice, and a subscription to each would re-bind this listener on every file
        // step for a key that is pressed far less often than j.
        case "e": {
          event.preventDefault();
          const slice = selectActiveSlice(useReviewStore.getState());
          if (slice === null) {
            break;
          }
          const target = editorRequestFor({
            files: slice.diff.phase === "loaded" ? slice.diff.files : null,
            selectedFilePath: slice.selectedFilePath,
            activeCommentId: slice.activeCommentId,
            comments: slice.comments,
          });
          if (target !== null) {
            void openInEditor({ kind: "file", sessionId: slice.id, ...target });
          }
          break;
        }
        // g opens the pull request on GitHub, ⇧G the focused file (or the focused comment's
        // lines) in it — both nothing on a review that names no pull request. Read at the press
        // like `e`, and for the same reason. `G` is the shifted key, as `R` is below.
        case "g":
        case "G":
          event.preventDefault();
          openActiveOnGitHub(event.key === "g" ? "pullRequest" : "focused");
          break;
        case "j":
        case "k":
          event.preventDefault();
          selectAdjacentFile(event.key === "j" ? 1 : -1);
          break;
        // On the Summary the comments are its rows, so n/p move the focused row down and up
        // the page and the reader stays on it; everywhere else they walk the diff's comments,
        // leaving a page for the card. Which one is read at the press, like `e`.
        case "n":
        case "p": {
          event.preventDefault();
          const direction = event.key === "n" ? 1 : -1;
          const surface = selectActiveSlice(useReviewStore.getState())?.surface ?? "diff";
          if (listsFindings(surface)) {
            stepFinding(direction);
          } else {
            stepComment(direction);
          }
          break;
        }
        // ⏎ opens or shuts the focused row on the Summary, and means nothing elsewhere. A ⏎ a
        // control already handled never gets here (`shortcutBlocked` reads `defaultPrevented`),
        // and a focused control the browser presses itself on ⏎ — the row's own button, whose
        // click is the same toggle, or a file row inside the tree's shadow root — stands this
        // down (`answersEnter`, asked about the real target, `keyTarget`).
        case "Enter": {
          const slice = selectActiveSlice(useReviewStore.getState());
          if (
            slice === null ||
            !listsFindings(slice.surface) ||
            slice.activeCommentId === null ||
            answersEnter(keyTarget(event))
          ) {
            break;
          }
          event.preventDefault();
          toggleFinding(slice.activeCommentId);
          break;
        }
        // Marking does not move: a reader who marks the file they are looking at is still
        // looking at it, and a surface that jumped out from under that press would make the
        // whole gesture something to be careful with.
        case "r":
          event.preventDefault();
          toggleFileRead();
          break;
        // ⇧R is that same mark asked for *with* the move — r then j, which is the pair a
        // reader repeats a few dozen times a review, except that it lands on the next file
        // they still owe rather than the next one along. Shift is what keeps both gestures:
        // moving stays something you ask for, so `r` above can go on not moving.
        //
        // Not guarded on `event.shiftKey`: `R` *is* the shifted key, and the switch above
        // reads `r`, so the two cases cannot take each other's press.
        case "R":
          event.preventDefault();
          markFileReadAndAdvance();
          break;
        // No preventDefault — Escape is shared (the layer tree clears its solo with it, a
        // field clears its filter), and this handler only ever ends the comment walk.
        case "Escape":
          clearActiveComment();
          break;
        default:
          break;
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    selectAdjacentFile,
    stepComment,
    stepFinding,
    toggleFinding,
    clearActiveComment,
    toggleFileRead,
    markFileReadAndAdvance,
    openInEditor,
  ]);
}

/** F6 (⇧F6 backwards) steps focus between the shell's big regions — the layer tree, the
 * comment overview, the file tree, and the diff or the doc. Mounted at the app level for
 * the same reason `o` is: the regions it walks are spread across both screens, and it has
 * to keep working whichever one is up.
 *
 * A modifier guard is deliberately absent past shift: F6 is a function key, so it cannot
 * collide with typing, and it must keep working while focus is in the file filter — that
 * field is *inside* a region, and being stuck in it is exactly what this key is for. */
function useRegionShortcut(): void {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== "F6" || event.metaKey || event.ctrlKey || event.altKey) {
        return;
      }
      const target = nextRegion(visibleRegions(), document.activeElement, event.shiftKey ? -1 : 1);
      if (target === null) {
        return;
      }
      event.preventDefault();
      target.focus();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);
}

/** Back and forward through the active tab's history, from the three places a reader reaches for
 * them besides the title bar's ‹ ›: the Go menu's ⌘[ / ⌘] (and the trackpad swipe main sends on
 * the same channels), and the mouse's own back and forward buttons — `mouseup` with `button` 3
 * and 4, which Chromium reports on macOS as everywhere, and whose default (a page history this
 * single-page app does not have) is suppressed.
 *
 * All of them stand down while the reader is typing or a sheet is up. A comment draft lives in the
 * diff pane's own state, and Back to the overview unmounts the pane: a ⌘[ meant as an editor's
 * outdent, or a thumb resting on a side button, would throw the draft away. That is stricter than
 * the menu's other chords, which fire from a field on purpose (⌘B, ⌘,) — none of those can
 * unmount anything. Under a sheet, Back would move the page the sheet is covering, the failure
 * `shortcut-guard.ts` exists for. */
function useHistoryCommands(): void {
  const goBack = useReviewStore((state) => state.goBack);
  const goForward = useReviewStore((state) => state.goForward);

  useEffect(() => {
    const blocked = (): boolean => isEditable(document.activeElement) || modalOpen();
    const go = (direction: "back" | "forward"): void => {
      if (blocked()) {
        return;
      }
      if (direction === "back") {
        goBack();
      } else {
        goForward();
      }
    };
    const onMouseUp = (event: MouseEvent): void => {
      if (event.button !== 3 && event.button !== 4) {
        return;
      }
      event.preventDefault();
      go(event.button === 3 ? "back" : "forward");
    };
    window.addEventListener("mouseup", onMouseUp);
    const unsubscribe = window.reviewer?.onHistoryCommand(go);
    return () => {
      window.removeEventListener("mouseup", onMouseUp);
      unsubscribe?.();
    };
  }, [goBack, goForward]);
}

/** The first-run guide's two app-level facts: it asks main whether it has ever run, and it
 * counts itself run the moment a review turns up while it is open — the CLI is installed,
 * the agent knows the way, and there is a diff waiting behind the card, which is every
 * question the guide asks answered at once.
 *
 * Both live here rather than in the card because the card unmounts at exactly the moment the
 * second one has to fire: a session arriving is what takes the start screen off the screen.
 *
 * "Turns up" is strictly an arrival — a tab restored from last launch is not evidence of
 * anything, and treating it as one marked the guide read on behalf of every reader who had
 * one open. The boot phase is part of that test because hydration settles the store and
 * restores the strip in a single commit, so "there was no session and now there is" is
 * otherwise true of every launch that restores one. */
function useOnboardingLifecycle(): void {
  const hydrate = useOnboardingStore((state) => state.hydrate);
  const open = useOnboardingStore((state) => state.open);
  const finish = useOnboardingStore((state) => state.finish);
  const activeSessionId = useReviewStore((state) => state.activeSessionId);
  const booted = useReviewStore((state) => state.boot === "ready");

  useEffect(() => {
    void hydrate();
  }, [hydrate]);

  const previous = useRef({ booted: false, sessionId: null as string | null });
  useEffect(() => {
    const arrived =
      previous.current.booted && previous.current.sessionId === null && activeSessionId !== null;
    previous.current = { booted, sessionId: activeSessionId };
    if (open && arrived) {
      finish();
    }
  }, [open, activeSessionId, booted, finish]);
}

/** The recents picker, wired to the same command the File menu sends so the accelerator and
 * the menu item are one action rather than two implementations of one. Toggling rather than
 * opening: the key that put the panel up is the one a reader will press to take it down, and
 * arriving at a panel that is already open and pressing it again should not be a no-op. */
function useRecentReviewsCommand(): void {
  const open = useRecentReviewsStore((state) => state.open);
  const openPanel = useRecentReviewsStore((state) => state.openPanel);
  const close = useRecentReviewsStore((state) => state.close);

  useEffect(() => {
    const bridge = window.reviewer;
    if (!bridge) {
      return;
    }
    return bridge.onOpenRecentReviewsCommand(() => {
      if (open) {
        close();
      } else {
        openPanel();
      }
    });
  }, [open, openPanel, close]);
}

/** Review Pull Request…, on the File menu's ⇧⌘P command — the dialog's only way in. Toggling,
 * for the recents picker's reason. */
function useReviewPullRequestCommand(): void {
  const toggle = usePullRequestStore((state) => state.toggle);
  useEffect(() => window.reviewer?.onReviewPullRequestCommand(toggle), [toggle]);
}

/** The settings dialog, on the app menu's ⌘, command. Toggling, for the recents picker's
 * reason: the chord that put it up is the one a reader presses to take it down. */
function useSettingsCommand(): void {
  const toggleDialog = useSettingsStore((state) => state.toggleDialog);
  useEffect(() => window.reviewer?.onOpenSettingsCommand(toggleDialog), [toggleDialog]);
}

/** The rail, on the View menu's ⌘B command. Mounted here rather than in AppShell, beside the
 * other menu subscriptions, because the preference it flips is app-wide and outlives the shell
 * branch that happens to be rendering: a chord pressed on a start tab still answers. */
function useSidebarCommand(): void {
  const toggleRail = useUiPrefsStore((state) => state.toggleRail);
  useEffect(() => window.reviewer?.onToggleSidebarCommand(toggleRail), [toggleRail]);
}

/** The checkout, on the File menu's Open Repository in Editor command — the same request the
 * title bar's button sends, so the two cannot open different things.
 *
 * The session is read at the click rather than subscribed to, the way `e` reads its target:
 * this fires far less often than the active tab changes, and a subscription would re-bind the
 * listener on every tab switch. With no session there is nothing to open and nothing to say
 * about it — unlike the refusals main answers with, which the banner explains. */
function useOpenRepoInEditorCommand(): void {
  const open = useEditorStore((state) => state.open);
  useEffect(
    () =>
      window.reviewer?.onOpenRepoInEditorCommand(() => {
        const sessionId = useReviewStore.getState().activeSessionId;
        if (sessionId !== null) {
          void open({ kind: "repo", sessionId });
        }
      }),
    [open],
  );
}

/** File ▸ Open Pull Request on GitHub — the same action as `g`, so the two cannot open different
 * things. Main enables the item only while the active session names a pull request. */
function useOpenPullRequestOnGitHubCommand(): void {
  useEffect(
    () =>
      window.reviewer?.onOpenPullRequestOnGitHubCommand(() => openActiveOnGitHub("pullRequest")),
    [],
  );
}

/** GitHub's facts about the active review's pull request, and what is happening on it, asked
 * again when the window comes back to the front — signed in, past `FOCUS_REFRESH_MS`, and for
 * that one pull request only (`lib/focus-refresh.ts` holds the rules). Everything is read at the
 * focus rather than subscribed to, so a tab switch or a new answer does not re-bind the listener.
 * A new head is what moves the overview's "moved" line, which asks its compare for the new pair
 * itself. While gh is signed in, the focus also asks main for the status, which reads gh's
 * sign-in again once it is that old (`main/github/gh/gh.ts`'s `REVERIFY_MS`): a `gh auth switch`
 * in a terminal changes the login shown, and what the old login was shown — this pull request's
 * facts among it — is asked again as the new one (`lib/github-recheck.ts`).
 *
 * On the start screen the same focus asks again for the reader's review queue, under the same
 * clock (`shouldRefreshQueueOnFocus`), and re-reads the reviews on disk with it, so a review the
 * agent wrote meanwhile joins its pull request's row. */
function useFocusRefresh(): void {
  useEffect(() => {
    const onFocus = (): void => {
      const review = useReviewStore.getState();
      const origin = selectActiveSlice(review)?.reviewOrigin ?? null;
      const pr = origin?.pr ?? null;
      const github = useGitHubStore.getState();
      if (github.status?.gh.kind === "ready") {
        void rereadGitHubSignIn(pr);
      }
      const login = github.status?.gh.kind === "ready" ? github.status.gh.login : null;
      const startShown = review.activeSessionId === null || review.activeStartTabId !== null;
      const queue = useReviewQueueStore.getState();
      if (login !== null && shouldRefreshQueueOnFocus(queue.entry, login, startShown, Date.now())) {
        void queue.refresh(login);
        void useRecentReviewsStore.getState().refresh();
      }
      if (origin === null || pr === null) {
        return;
      }
      const store = usePullRequestFactsStore.getState();
      const reader = readerFor(github.status, pr.owner);
      if (shouldRefreshOnFocus(store.facts[factsKey(pr)] ?? null, reader, Date.now())) {
        void store.refresh(pr, origin.reviewedHead);
      }
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, []);
}

/** Main's word that the GitHub status the window holds is out of date — a post refused because
 * gh's sign-in is gone, gh gone, or a sign-in read again and found changed
 * (`main/github/connection.ts`). Answered with the same re-read a focus makes, `load` rather than
 * Check again: main has just read gh's sign-in itself, so finding gh again from the login shell
 * would cost seconds and draw "Checking…" to learn nothing more. The re-read reaches the cards'
 * Post, Settings ▸ GitHub's sentence and the inbox through the status they all read, and a new
 * sign-in also asks again what the old one was shown (`lib/github-recheck.ts`). */
function useGitHubConnectionChanged(): void {
  useEffect(
    () =>
      window.reviewer?.onGitHubConnectionChanged(() => {
        const pr = selectActiveSlice(useReviewStore.getState())?.reviewOrigin?.pr ?? null;
        void rereadGitHubSignIn(pr);
      }),
    [],
  );
}

/** The reader's command as main keeps it, asked once at launch so the queue, the dialog and the
 * overview know before the first press whether Review runs it; and its runs, asked again whenever
 * main says one changed state (`command:runs-changed`), the one answer about runs. */
function useAgentCommand(): void {
  useEffect(() => {
    const store = useAgentCommandStore.getState();
    void store.load();
    void store.loadRuns();
    return window.reviewer?.onAgentCommandRunsChanged(() => {
      void useAgentCommandStore.getState().loadRuns();
    });
  }, []);
}

/** Main's background check of the review queue (`main/queue-watch/`), asked once at launch so the
 * start page knows before the first check what to mark and whether to offer Notify me.
 *
 * On `queue-watch:changed` the window asks the status again and, once it has it, the queue, for
 * the login gh is signed in as: the check that changed something has just put GitHub's answer in
 * main's memo, so this ask is answered from there and makes no request of its own. The store's
 * `load` would let an answer under a minute old stand, so it is handed the check's time and asks
 * whenever the answer it holds is older than that; the reviews on disk are read again with it, as
 * the start page's own Refresh does. A changed status alone (paused, how macOS answered) asks
 * nothing more.
 *
 * On `queue-watch:show`, a click on the notification, the start page comes forward without
 * closing or replacing what is open (`lib/queue-watch-visit.ts`'s `startStopFor`), and the first
 * row marked New is scrolled into view once the page has drawn it. */
function useQueueWatch(): void {
  useEffect(() => {
    void useQueueWatchStore.getState().load();
    const bridge = window.reviewer;
    if (!bridge) {
      return;
    }
    const unsubscribes = [
      bridge.onQueueWatchChanged(() => {
        void useQueueWatchStore
          .getState()
          .load()
          .then(() => {
            const lastCheck = useQueueWatchStore.getState().status?.lastCheck ?? null;
            const gh = useGitHubStore.getState().status?.gh;
            if (lastCheck === null || gh?.kind !== "ready") {
              return;
            }
            void useReviewQueueStore.getState().load(gh.login, Date.parse(lastCheck));
            void useRecentReviewsStore.getState().refresh();
          });
      }),
      bridge.onQueueWatchShow(() => {
        const review = useReviewStore.getState();
        const stop = startStopFor(review.tabs, review.activeSessionId, review.activeStartTabId);
        switch (stop.kind) {
          case "here":
            break;
          case "startTab":
            review.activateStartTab(stop.id);
            break;
          case "newStartTab":
            review.openStartTab();
            break;
        }
        useQueueWatchStore.getState().askReveal();
      }),
    ];
    return () => {
      for (const unsubscribe of unsubscribes) {
        unsubscribe();
      }
    };
  }, []);
}

/** The pane a review stands on. A closed switch, so a fourth surface does not compile until it
 * says what it draws. Each page is keyed per session for its scroll position, which is per
 * session (`docTops`): two reviews both standing on their Summary are otherwise one mounted
 * scroller, and switching tabs would carry the first one's position into the second — and then
 * record it there. */
function ReviewSurface({
  surface,
  sessionId,
}: {
  surface: Surface;
  sessionId: string | null;
}): ReactElement {
  switch (surface) {
    case "summary":
      return <SummaryScreen key={sessionId} />;
    case "guide":
      return <GuideScreen key={sessionId} />;
    case "diff":
      return <DiffScreen />;
  }
}

export function App(): ReactElement {
  const activeSessionId = useReviewStore((state) => state.activeSessionId);
  // The start screen is the shell's content either because there is no review to show, or
  // because the reader has a start tab focused over the one they have open (⌘T / the strip's
  // `+`).
  const activeStartTabId = useReviewStore((state) => state.activeStartTabId);
  // A document page replaces the diff pane while it is the reader's stop. The slice's invariant
  // (a page implies an overview exists) is re-checked here so a session without one can never
  // resolve to an empty screen.
  const surface = useReviewStore((state) => {
    const slice = selectActiveSlice(state);
    return slice === null || slice.overview === null ? "diff" : slice.surface;
  });
  const openFailure = useReviewStore((state) => state.openFailure);
  const hydrate = useReviewStore((state) => state.hydrate);
  const openRepository = useReviewStore((state) => state.openRepository);
  const openReview = useReviewStore((state) => state.openReview);
  const exportReview = useReviewStore((state) => state.exportReview);
  const exportReviewMarkdown = useReviewStore((state) => state.exportReviewMarkdown);
  const copyActiveCommentPrompt = useReviewStore((state) => state.copyActiveCommentPrompt);
  const copyAllCommentsPrompt = useReviewStore((state) => state.copyAllCommentsPrompt);
  const syncSessions = useReviewStore((state) => state.syncSessions);
  const closeSession = useReviewStore((state) => state.closeSession);
  const cycleActiveSession = useReviewStore((state) => state.cycleActiveSession);
  const activateTabByOrdinal = useReviewStore((state) => state.activateTabByOrdinal);
  const openStartTab = useReviewStore((state) => state.openStartTab);
  const showStart = activeSessionId === null || activeStartTabId !== null;
  // The rows marked New are one visit's (`stores/queue-watch.ts`): a review coming to the front
  // ends it. Read off the switch itself rather than the start page's unmount, which also runs when
  // one start tab gives way to another and, under StrictMode in development, right after the first
  // mount, where it took the marks `seen` had just set.
  const endVisit = useQueueWatchStore((state) => state.endVisit);
  useEffect(() => {
    if (!showStart) {
      endVisit();
    }
  }, [showStart, endVisit]);

  useEffect(() => {
    void hydrate();
  }, [hydrate]);

  usePageShortcuts();
  useHistoryCommands();
  useReviewShortcuts();
  useRegionShortcut();
  useOnboardingLifecycle();
  useRecentReviewsCommand();
  useSettingsCommand();
  useReviewPullRequestCommand();
  useSidebarCommand();
  useFocusRefresh();
  useGitHubConnectionChanged();
  useAgentCommand();
  useQueueWatch();
  useOpenRepoInEditorCommand();
  useOpenPullRequestOnGitHubCommand();

  useEffect(() => {
    const bridge = window.reviewer;
    if (!bridge) {
      return;
    }
    const unsubscribes = [
      bridge.onOpenRepoCommand(() => void openRepository()),
      bridge.onOpenReviewCommand(() => void openReview()),
      bridge.onExportReviewCommand(() => void exportReview()),
      bridge.onExportReviewMarkdownCommand(() => void exportReviewMarkdown()),
      // ⇧⌘C / ⌥⇧⌘C. The return value is dropped here on purpose: the control that speaks
      // for what was copied flashes off the store's own record (`promptCopy`), so a
      // keystroke and a click are acknowledged by the same glyph through the same path.
      bridge.onCopyCommentPromptCommand(() => void copyActiveCommentPrompt()),
      bridge.onCopyAllCommentsPromptCommand(() => void copyAllCommentsPrompt()),
      // A CLI/`open-file` import wrote a session in main; re-list to surface it.
      bridge.onSessionsChanged(() => void syncSessions()),
      bridge.onNewTabCommand(openStartTab),
      bridge.onCloseTabCommand(() => closeSession()),
      bridge.onCycleTabCommand(cycleActiveSession),
      bridge.onActivateTabCommand(activateTabByOrdinal),
    ];
    return () => {
      for (const unsubscribe of unsubscribes) {
        unsubscribe();
      }
    };
  }, [
    openRepository,
    openReview,
    exportReview,
    exportReviewMarkdown,
    copyActiveCommentPrompt,
    copyAllCommentsPrompt,
    syncSessions,
    closeSession,
    cycleActiveSession,
    activateTabByOrdinal,
    openStartTab,
  ]);

  return (
    <DiffWorkerPool>
      {/* Outside the shell, not in it: `?` has to answer from the start screen too, before
          there is any session for the shell to be about. */}
      <ShortcutsDialog />
      {/* App-level for the same reason: settings are about the app, and ⌘, has to answer on
          the start screen as much as over a diff. */}
      <SettingsDialog />
      {/* Same placement, same reason: the searchable list of past reviews has to be reachable
          from inside a review, where there is no page listing them. The start screen lists them
          all itself and never opens this. */}
      <RecentReviews />
      {/* App-level too: a pull request is reviewed from wherever the reader is. The menu (⇧⌘P)
          opens it empty; a queue row on the start screen opens it on its pull request when the
          row's own Review cannot go straight through. */}
      <PullRequestDialog />
      {/* Every comment for the author, to read, hold back and post (`PostSheet.tsx`). Up here
          because the rail's foot and the overview both open it, and the rail can be put away. */}
      <PostSheet />
      {/* The one question posting asks (the pull request moved past the reviewed commit). Up
          here rather than in the sheet: Post on a card raises it too, with the rail put away.
          After the sheet, so a post from the sheet raises it over the sheet. */}
      <HeadMovedDialog />
      <ReviewDropZone>
        <AppShell
          // The standing "no rvw, no reviews" notice. The shell's, not a session's, because it
          // is true of the app rather than of whatever is open — drawn at the top of the content
          // well so it never covers what the well shows (`CliBanner`).
          notice={<CliBanner />}
          banner={
            <>
              <OpenFailureBanner />
              <ReviewOpenFailureBanner />
              <ReviewExportFailureBanner />
              <EditorOpenFailureBanner />
            </>
          }
          sidebar={
            showStart ? null : (
              <Sidebar>
                {/* Keyed per session so the selector/tree view resets on entry. */}
                <SidebarNav key={activeSessionId} />
              </Sidebar>
            )
          }
        >
          {showStart ? (
            // Everything before the first review, the moment after the last tab closes, and
            // any time the reader focuses a start tab over a review they are keeping. It owns
            // its own settling, so nothing here waits on the store.
            //
            // Keyed per start tab so each one keeps its own screen state — a half-typed search
            // on one is not a half-typed search on the next, which is what having two of them
            // is for.
            <StartScreen key={activeStartTabId ?? "start"} failure={openFailure} />
          ) : (
            <ReviewSurface surface={surface} sessionId={activeSessionId} />
          )}
        </AppShell>
      </ReviewDropZone>
    </DiffWorkerPool>
  );
}
