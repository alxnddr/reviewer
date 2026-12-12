import { useEffect, useRef, useState } from "react";
import type { GitHubQueue, GitHubQueueFailure } from "../../../shared/github-ipc";
import { pullRequestKey } from "../../../shared/pull-request";
import type { Loadable } from "../stores/pull-request-facts";
import { useQueueWatchStore } from "../stores/queue-watch";
import { asksSeen, type SeenMoment } from "./queue-watch-visit";

// The start page's half of "seen" (`queue-watch:seen`): the effect that tells main the reader is
// looking at the queue, at the moments `lib/queue-watch-visit.ts`'s `asksSeen` decides, and the
// window's focus and visibility it reads. The decision has its tests there; this is the wiring,
// and the focus tracking is DOM-only, so it is left untested rather than tested against a stub.

/** Whether the window is in front of the reader: focused, and not hidden (minimised, another
 * Space). A blur is taken at its word, because `document.hasFocus()` read inside the blur handler
 * can still answer for the element that is losing focus. */
function useWindowLooked(): boolean {
  const [looked, setLooked] = useState(
    () => document.hasFocus() && document.visibilityState === "visible",
  );
  useEffect(() => {
    const focus = (): void => setLooked(document.visibilityState === "visible");
    const blur = (): void => setLooked(false);
    const visibility = (): void =>
      setLooked(document.hasFocus() && document.visibilityState === "visible");
    window.addEventListener("focus", focus);
    window.addEventListener("blur", blur);
    document.addEventListener("visibilitychange", visibility);
    return () => {
      window.removeEventListener("focus", focus);
      window.removeEventListener("blur", blur);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, []);
  return looked;
}

/** Tells main the reader has seen the queue while it is drawn (`shown`: the start page in front
 * and no search hiding it) and the window is in front of them. */
export function useQueueSeen(
  queue: Loadable<GitHubQueue, GitHubQueueFailure> | null,
  shown: boolean,
): void {
  const watching = useQueueWatchStore(
    (state) => state.status !== null && state.status.every !== "off",
  );
  // One string, so the selector's answer compares by value and a status with the same pull
  // requests unseen renders nothing.
  const unseen = useQueueWatchStore((state) =>
    (state.status?.unseen ?? []).map((pr) => pullRequestKey(pr)).join(" "),
  );
  const seen = useQueueWatchStore((state) => state.seen);
  const windowLooked = useWindowLooked();
  const fetchedAt = queue?.phase === "loaded" ? queue.fetchedAt : null;
  const previous = useRef<SeenMoment | null>(null);

  useEffect(() => {
    const now: SeenMoment = {
      watching,
      queueShown: shown && fetchedAt !== null,
      windowLooked,
      fetchedAt,
      unseen,
    };
    if (asksSeen(previous.current, now)) {
      void seen();
    }
    previous.current = now;
  }, [watching, shown, windowLooked, fetchedAt, unseen, seen]);
}
