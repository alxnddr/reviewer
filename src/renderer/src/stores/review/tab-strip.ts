import { clamp } from "../../../../shared/clamp";
import type { SessionId } from "../../../../shared/session";
import type { ReviewState } from "./state";

export type StartTabId = string;

export type TabStop = { kind: "session"; id: SessionId } | { kind: "start"; id: StartTabId };

export function createStartTabIds(): () => StartTabId {
  let startTabSequence = 0;
  return () => {
    startTabSequence += 1;
    return `start-${startTabSequence}`;
  };
}

export function sameTabStop(a: TabStop, b: TabStop): boolean {
  return a.kind === b.kind && a.id === b.id;
}

export function activeTabStop(
  state: Pick<ReviewState, "activeStartTabId" | "activeSessionId">,
): TabStop | null {
  if (state.activeStartTabId !== null) {
    return { kind: "start", id: state.activeStartTabId };
  }
  return state.activeSessionId === null ? null : { kind: "session", id: state.activeSessionId };
}

export function reconcileTabs(
  tabs: TabStop[],
  sessionIds: readonly SessionId[],
  at?: number,
): TabStop[] {
  const live = new Set(sessionIds);
  const kept = tabs.filter((stop) => stop.kind === "start" || live.has(stop.id));
  const known = new Set(kept.filter((stop) => stop.kind === "session").map((stop) => stop.id));
  const added: TabStop[] = sessionIds
    .filter((id) => !known.has(id))
    .map((id) => ({ kind: "session", id }));
  if (added.length === 0) {
    return kept;
  }
  const index = at === undefined ? kept.length : clamp(at, 0, kept.length);
  return [...kept.slice(0, index), ...added, ...kept.slice(index)];
}

export function claimStartTabSlot(
  tabs: TabStop[],
  from: StartTabId,
  sessionId: SessionId,
): TabStop[] {
  if (!tabs.some((stop) => stop.kind === "start" && stop.id === from)) {
    return tabs;
  }
  const without = tabs.filter((stop) => stop.kind !== "session" || stop.id !== sessionId);
  const slot = without.findIndex((stop) => stop.kind === "start" && stop.id === from);
  return [
    ...without.slice(0, slot),
    { kind: "session", id: sessionId },
    ...without.slice(slot + 1),
  ];
}

export function neighbourStop(tabs: TabStop[], index: number): TabStop | null {
  return tabs[index + 1] ?? tabs[index - 1] ?? null;
}

export function nearestSessionStop(tabs: TabStop[], index: number): SessionId | null {
  for (let step = 1; step <= tabs.length; step += 1) {
    const right = tabs[index + step];
    if (right?.kind === "session") {
      return right.id;
    }
    const left = tabs[index - step];
    if (left?.kind === "session") {
      return left.id;
    }
  }
  return null;
}
