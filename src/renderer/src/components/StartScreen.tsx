import { useEffect, type ReactElement } from "react";
import type { GitFailure } from "../../../shared/git";
import { AgentPromptBlock } from "@/components/AgentPrompt";
import { DiffField } from "@/components/DiffField";
import { GitFailureText } from "@/components/GitFailureText";
import { OnboardingCard } from "@/components/Onboarding";
import { ReviewHistory } from "@/components/ReviewHistory";
import { START_INSET, StartHeading, StartRule } from "@/components/StartChrome";
import { Kbd } from "@/components/ui/kbd";
import { shortcut } from "@/lib/shortcuts";
import { cn } from "@/lib/utils";
import { useGitHubStore } from "@/stores/github";
import { useOnboardingStore } from "@/stores/onboarding";
import { useRecentReviewsStore } from "@/stores/recent-reviews";
import { useReviewStore } from "@/stores/review";
import { queueFor, useReviewQueueStore } from "@/stores/review-queue";

// What the window is when it holds no review: after the first-run guide, after the last tab is
// closed, and whenever the reader focuses a start tab from the strip.
//
// It is built out of the app's own materials — the diff surface, the rail's 36px section bar,
// the same rows and the same ink — rather than the frosted card floating over a field of fake
// code that used to stand here. That card was the only surface in the app that looked like
// that: a reader met it first, learned nothing from it about where they were about to be, and
// then never saw anything resembling it again. The guide can afford to be a card — it is shown
// once, and it is *about* the app rather than part of it. This screen is part of the app.
//
// The shape is a pane, not a document: a header that stays put and one scrolling list under it.
// Without gh the instructions at the top are two lines a reader reads once and scrolls past
// forever, so they do not scroll, and the list, which is the part with more of it than fits, is
// the part that moves. It is also the order of the two errands: asking for a review is the only
// thing that works on a fresh install, and coming back to one is the errand every day after that.
//
// The screen names what is on it, one heading each, in one register (see StartChrome): "Ask
// your agent for a review", then "Recent reviews", or, while gh is ready, "Pull requests", "Ask
// your agent for a review" and "Other reviews". That is what divides the page: a line of prose
// across the top was read as body text, sat at the same weight as everything under it, and left
// the halves looking like one undivided column. The hairlines that remain are held to the reading
// column for the same reason: a full-bleed rule across a window this wide is louder than the
// boundary it marks.
//
// **With gh ready the order is the reader's day, three errands in it.** The pull requests they
// review are the daily errand, so the queue is first (`ReviewQueue.tsx`): GitHub's answer joined
// with the reviews here, each review drawn under its pull request. Asking an agent to review a
// local branch is the second, so "Ask your agent for a review" follows the queue inside the
// scroller rather than standing fixed above it, where at 800×500 it took almost half the window
// and left fewer than three pull requests in view. The reviews tied to no queued pull request are
// the third, under "Other reviews" (`ReviewHistory.tsx`). Only the search field stays pinned,
// since it finds a review in any of them. This screen once named exactly two things and kept
// Review Pull Request… to the menu as a different errand; asking a reader to open a dialog to
// learn what waits on them was the wrong side of that line, because the pull requests they review
// are where their reviews come from and go back to. The rejected alternatives: a third heading
// beside the list (two lists of the same reviews, which disagree about where one lives), and a
// button that opens the dialog (one more step to the thing the reader came to see). Without gh
// the page is what it was to the pixel, because a username-only search cannot say which pull
// requests are the reader's to act on, and the dialog's inbox still serves that reader.
//
// One faint line sits at the foot, and the test it passed is the one that removed what used to
// be there. A pair of quiet doors once sat here — open a review file, read the guide again — and
// both were answers to questions this screen does not raise: the list *is* how a reader comes
// back to a review, and a file picker beside it only matters for the review that is not in the
// list. Both still exist where a reader looks for them by habit rather than by reading: ⇧⌘O and
// File ▸ Open Review… for the picker. Neither comes back.
//
// The line that is there (`PlainDiffFoot`) duplicates nothing on the page, and its question is
// raised here and nowhere else: this is the screen a person with no review is standing on, every
// other word on it says "review", and so nobody has a reason to guess that ⌘O opens any
// repository as a plain diff — a branch's commits, a second branch to compare to, a range
// brushed out of the list. Habit only finds a door the reader knows exists; the line is less a
// second door than the one sentence that says the room is there. It is the only entry to a
// plain session drawn in the window (the others are File ▸ Open Repository… and the `?` sheet).
//
// It is deliberately not a heading, a button or a row. Reading a plain diff is a different
// purpose from reading a review, so it stays out of the sight path (the headings, the prompt, the
// list) in the rail's own foot-line register (xs, faint), pinned under the scroller so it is
// findable without scrolling and never moves.
//
// While the guide is up it owns the whole surface, and none of this shows behind it.

type StartScreenProps = {
  /** A failed open has no session pane to report in; this screen carries it. */
  failure: GitFailure | null;
};

export function StartScreen({ failure }: StartScreenProps): ReactElement {
  const booted = useReviewStore((state) => state.boot === "ready");
  const guideOpen = useOnboardingStore((state) => state.open);
  const refreshRecents = useRecentReviewsStore((state) => state.refresh);
  const loadQueue = useReviewQueueStore((state) => state.load);
  const login = useGitHubStore((state) =>
    state.status?.gh.kind === "ready" ? state.status.gh.login : null,
  );

  // Read the reviews directory as soon as this screen is up: the list below is most of what the
  // screen is, and `rvw emit` writes into that directory while this window is running — so the
  // answer is re-read every time the screen is entered rather than cached from the last time.
  // It is one directory listing and it is off the critical path; the header renders without it.
  useEffect(() => {
    void refreshRecents();
  }, [refreshRecents]);
  // The queue, for the login gh is signed in as, when the screen is entered, again when that
  // login changes, and again whenever the store holds nothing at all for it (`unasked`): the
  // store asks only when its answer is over a minute old, or not loaded and no ask is out. Not
  // behind the guide, which owns the surface, and not before the store has booted.
  //
  // `unasked` is what keeps this screen from standing on "Asking GitHub…" with nothing asked.
  // The store makes "loading" mean an ask is out; the one other state with no answer coming is
  // no entry for this login, which an ask for another login leaves behind, and this effect asks
  // again the moment it appears rather than waiting for the login to change.
  const drawn = booted && !guideOpen;
  const unasked = useReviewQueueStore(
    (state) => login !== null && queueFor(state.entry, login) === null,
  );
  useEffect(() => {
    if (drawn && login !== null) {
      void loadQueue(login);
    }
  }, [drawn, login, unasked, loadQueue]);

  if (guideOpen) {
    return (
      <div className="relative flex h-full items-center justify-center overflow-hidden">
        <DiffField />
        <OnboardingCard />
      </div>
    );
  }

  // Nothing until the store has answered. A relaunch that restores a session resolves inside a
  // frame or two, and painting a whole "you have nothing open" screen in front of a reader who
  // has three tabs open would be a lie that then vanishes. The surface is up from the first
  // frame, which is what stops that being a flash of empty chrome.
  if (!booted) {
    return <div className="h-full bg-diff-surface" />;
  }

  // A repository that would not open has nowhere else to be said from here.
  const failureLine = failure !== null && (
    <p className={cn("text-sm leading-relaxed text-text-muted", login === null && "mt-2")}>
      <GitFailureText failure={failure} />
    </p>
  );
  // Asking for a review of a local branch: fixed at the top without gh, and with gh drawn in the
  // scroller between the queue and the other reviews (see the header for why).
  const askAgent = (
    <>
      <StartHeading id="ask-agent-heading">Ask your agent for a review</StartHeading>
      <div className="mt-2">
        <AgentPromptBlock />
      </div>
    </>
  );

  return (
    <div className="flex h-full flex-col bg-diff-surface">
      {/* The standing `rvw` notice, when it shows, sits above this screen in the shell's
          content well (see CliBanner), so the heading starts under it rather than beneath it. */}
      {(login === null || failure !== null) && (
        <header className="shrink-0 px-6 pt-4">
          {/* Inset to the rows' own text edge (see START_INSET) so every line on the screen —
              headings, prompt, search glyph, rows — starts at one x. */}
          <div className={cn("mx-auto max-w-3xl", START_INSET)}>
            {login === null && askAgent}
            {failureLine}
          </div>
        </header>
      )}

      <ReviewHistory askAgent={login === null ? null : askAgent} />
      <PlainDiffFoot />
    </div>
  );
}

/** The way into a plain diff — see the header for why it is here and why it is this quiet.
 *
 * `shrink-0` under the list's `flex-1` scroller is what pins it: a short window takes the height
 * out of the list, never out of this. The key is read from the registry and drawn as a bare
 * `Kbd` rather than through `ShortcutHint`, which would print the registered label a second
 * time beside the button that already says it. */
function PlainDiffFoot(): ReactElement {
  const openRepository = useReviewStore((state) => state.openRepository);

  return (
    <footer className="shrink-0 px-6 pb-3">
      <div className="mx-auto max-w-3xl">
        <StartRule />
        <p className={cn(START_INSET, "pt-2.5 text-xs leading-relaxed text-text-faint")}>
          No review to read?{" "}
          <button
            type="button"
            onClick={() => void openRepository()}
            className="rounded-sm text-text-muted underline decoration-text-faint underline-offset-2 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
          >
            Open a repository
          </button>{" "}
          {shortcut("repo.open").keys.map((key) => (
            <Kbd key={key}>{key}</Kbd>
          ))}{" "}
          to browse its commits and compare branches.
        </p>
      </div>
    </footer>
  );
}
