import type { StartTabId, TabStop } from "../stores/review/tab-strip";

// Two decisions about the start page and main's background check (`main/queue-watch/`), pure so
// each has a test: when the window tells main the reader has seen the queue, and where a click on
// the notification takes them.
//
// **Seen is drawn and in front of the reader.** Main clears the Dock's count and folds what the
// window drew into its baseline when the window says `queue-watch:seen`, so saying it for a
// window the reader is not looking at would clear the news before they meet it. So the queue must
// be on screen (the start page in front, no search hiding it, its answer loaded) and the window
// focused and visible: a window behind another app, minimised or on another Space is not seen,
// and the news waits for the reader to come back. Seen on every visit whatever the focus was
// rejected for that reason: with the start page as the window's last screen, every check's news
// would be cleared the moment it was told, while the reader was in another app.
//
// Within that, the window asks again only when something new is in front of the reader: the
// moment they start looking (entering the page, focusing the window), a new answer of the queue
// drawn, or pull requests main has told since the last ask. Not on every render, and not when
// main's answer empties what was unseen, which is the answer to the ask itself.
//
// **A click on the notification goes to the start page**, never a review and never Review: the
// start page already in front stays; else a start tab already in the strip is focused (the last
// one, which is the one the reader opened most recently); else a new one opens, ⌘T's action. A
// review tab is never closed or replaced, so the reader's place in it is where they left it.

/** What the seen decision reads, at one moment. */
export type SeenMoment = {
  /** Main's check is on (`QueueWatchStatus.every`), so seen means something to it. */
  watching: boolean;
  /** The queue's rows are on screen: the start page in front, no search, the answer loaded. */
  queueShown: boolean;
  /** The window is focused and visible. */
  windowLooked: boolean;
  /** When the drawn answer arrived, or null for none. */
  fetchedAt: number | null;
  /** Main's unseen pull requests, as one comparable string ("" for none). */
  unseen: string;
};

/** Whether the window says `queue-watch:seen` now, given the moment before. */
export function asksSeen(previous: SeenMoment | null, now: SeenMoment): boolean {
  if (!(now.watching && now.queueShown && now.windowLooked)) {
    return false;
  }
  if (
    previous === null ||
    !(previous.watching && previous.queueShown && previous.windowLooked) ||
    previous.fetchedAt !== now.fetchedAt
  ) {
    return true;
  }
  return now.unseen !== "" && now.unseen !== previous.unseen;
}

/** Where `queue-watch:show` lands. */
export type StartStop =
  | { kind: "here" }
  | { kind: "startTab"; id: StartTabId }
  | { kind: "newStartTab" };

export function startStopFor(
  tabs: readonly TabStop[],
  activeSessionId: string | null,
  activeStartTabId: StartTabId | null,
): StartStop {
  if (activeSessionId === null || activeStartTabId !== null) {
    return { kind: "here" };
  }
  const start = tabs.findLast((stop) => stop.kind === "start");
  return start === undefined ? { kind: "newStartTab" } : { kind: "startTab", id: start.id };
}
