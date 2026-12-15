import { useEffect, useRef, useState } from "react";
import type { GitHubQueue, GitHubQueueFailure } from "../../../shared/github-ipc";
import { pullRequestKey } from "../../../shared/pull-request";
import type { Loadable } from "../stores/pull-request-facts";
import { useQueueWatchStore } from "../stores/queue-watch";
import { asksSeen, type SeenMoment } from "./queue-watch-visit";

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

export function useQueueSeen(
  queue: Loadable<GitHubQueue, GitHubQueueFailure> | null,
  shown: boolean,
): void {
  const watching = useQueueWatchStore(
    (state) => state.status !== null && state.status.every !== "off",
  );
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
