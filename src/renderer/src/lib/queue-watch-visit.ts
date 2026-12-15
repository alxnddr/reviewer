import type { StartTabId, TabStop } from "../stores/review/tab-strip";

export type SeenMoment = {
  watching: boolean;
  queueShown: boolean;
  windowLooked: boolean;
  fetchedAt: number | null;
  unseen: string;
};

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
