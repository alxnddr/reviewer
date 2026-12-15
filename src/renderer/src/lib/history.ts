import type { DiffAnchor, DocPage, DocTops } from "./scroll";

// Discriminated by kind, not surface: navigation.test.ts flags a `surface:` literal written outside the store.
export type Place =
  | {
      kind: "summary";
      top: number;
      commentId: string | null;
      openFindings: ReadonlySet<string>;
    }
  | { kind: "guide"; top: number }
  | {
      kind: "diff";
      layerId: string | null;
      filePath: string | null;
      commentId: string | null;
      anchor: DiffAnchor | null;
    };

export type LivePosition =
  | { kind: "summary"; top: number }
  | { kind: "guide"; top: number }
  | { kind: "diff"; anchor: DiffAnchor | null };

export type History = { back: readonly Place[]; forward: readonly Place[] };

export const NO_HISTORY: History = { back: [], forward: [] };

export const HISTORY_LIMIT = 50;

export type PlaceView = {
  surface: DocPage | "diff";
  docTops: DocTops;
  activeLayerId: string | null;
  selectedFilePath: string | null;
  activeCommentId: string | null;
  openFindings: ReadonlySet<string>;
};

export function placeOf(view: PlaceView, live: LivePosition | null): Place {
  switch (view.surface) {
    case "summary": {
      const top = live?.kind === "summary" ? live.top : view.docTops.summary;
      return {
        kind: "summary",
        top: Math.max(0, Math.round(top)),
        commentId: view.activeCommentId,
        openFindings: view.openFindings,
      };
    }
    case "guide": {
      const top = live?.kind === "guide" ? live.top : view.docTops.guide;
      return { kind: "guide", top: Math.max(0, Math.round(top)) };
    }
    case "diff":
      return {
        kind: "diff",
        layerId: view.activeLayerId,
        filePath: view.selectedFilePath,
        commentId: view.activeCommentId,
        anchor: live?.kind === "diff" ? live.anchor : null,
      };
  }
}

export function samePlace(a: Place, b: Place): boolean {
  switch (a.kind) {
    case "summary":
      return (
        b.kind === "summary" &&
        a.top === b.top &&
        a.commentId === b.commentId &&
        sameMembers(a.openFindings, b.openFindings)
      );
    case "guide":
      return b.kind === "guide" && a.top === b.top;
    case "diff":
      return (
        b.kind === "diff" &&
        a.layerId === b.layerId &&
        a.filePath === b.filePath &&
        a.commentId === b.commentId &&
        (a.anchor === null
          ? b.anchor === null
          : b.anchor !== null &&
            a.anchor.path === b.anchor.path &&
            a.anchor.offset === b.anchor.offset)
      );
  }
}

export function recordStep(history: History, here: Place): History {
  const top = history.back.at(-1);
  const back =
    top !== undefined && samePlace(top, here) ? history.back : capped([...history.back, here]);
  if (back === history.back && history.forward.length === 0) {
    return history;
  }
  return { back, forward: [] };
}

export type HistoryDirection = "back" | "forward";

export function travel(
  history: History,
  here: Place,
  direction: HistoryDirection,
): { history: History; to: Place } | null {
  const from = direction === "back" ? history.back : history.forward;
  const index = from.findLastIndex((place) => !samePlace(place, here));
  const to = from[index];
  if (to === undefined) {
    return null;
  }
  const rest = from.slice(0, index);
  const other = capped([...(direction === "back" ? history.forward : history.back), here]);
  return {
    history: direction === "back" ? { back: rest, forward: other } : { back: other, forward: rest },
    to,
  };
}

export function canTravel(history: History, direction: HistoryDirection): boolean {
  return (direction === "back" ? history.back : history.forward).length > 0;
}

export function sameMembers(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  return a.size === b.size && [...a].every((id) => b.has(id));
}

function capped(stack: readonly Place[]): readonly Place[] {
  return stack.length > HISTORY_LIMIT ? stack.slice(stack.length - HISTORY_LIMIT) : stack;
}
