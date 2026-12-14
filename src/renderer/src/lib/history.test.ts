import { describe, expect, it } from "vitest";
import {
  canTravel,
  HISTORY_LIMIT,
  NO_HISTORY,
  placeOf,
  recordStep,
  samePlace,
  travel,
  type History,
  type Place,
  type PlaceView,
} from "./history";

const DOC_TOP: Place = { kind: "guide", top: 0 };
const DOC_DEEP: Place = { kind: "guide", top: 3000 };
const NONE_OPEN: ReadonlySet<string> = new Set();
const SUMMARY_DEEP: Place = {
  kind: "summary",
  top: 3000,
  commentId: null,
  openFindings: NONE_OPEN,
};

type DiffPlace = Extract<Place, { kind: "diff" }>;

function diff(layerId: string | null, offset: number, filePath = "a.ts"): DiffPlace {
  return {
    kind: "diff",
    layerId,
    filePath,
    commentId: null,
    anchor: { path: filePath, offset },
  };
}

const ON_GUIDE: PlaceView = {
  surface: "guide",
  docTops: { summary: 640, guide: 1200 },
  activeLayerId: null,
  selectedFilePath: "a.ts",
  activeCommentId: null,
  openFindings: NONE_OPEN,
};

const ON_SUMMARY: PlaceView = { ...ON_GUIDE, surface: "summary" };

const ON_DIFF: PlaceView = {
  surface: "diff",
  docTops: { summary: 640, guide: 1200 },
  activeLayerId: "layer-2",
  selectedFilePath: "b.ts",
  activeCommentId: "c1",
  openFindings: new Set(["c1"]),
};

describe("placeOf", () => {
  it("reads a page's live scroll over its last debounced report", () => {
    // The click that leaves is routinely made the instant scrolling stops, inside the debounce.
    expect(placeOf(ON_GUIDE, { kind: "guide", top: 1480.6 })).toEqual<Place>({
      kind: "guide",
      top: 1481,
    });
    expect(placeOf(ON_SUMMARY, { kind: "summary", top: 88.2 })).toEqual<Place>({
      kind: "summary",
      top: 88,
      commentId: null,
      openFindings: NONE_OPEN,
    });
  });

  it("falls back to that page's own report when it has no reader mounted", () => {
    expect(placeOf(ON_GUIDE, null)).toEqual<Place>({ kind: "guide", top: 1200 });
    expect(placeOf(ON_SUMMARY, null)).toEqual<Place>({
      kind: "summary",
      top: 640,
      commentId: null,
      openFindings: NONE_OPEN,
    });
  });

  it("keeps the Summary's focused row and its open rows with its pixel", () => {
    const open = new Set(["c3", "c4"]);
    expect(
      placeOf({ ...ON_SUMMARY, activeCommentId: "c3", openFindings: open }, null),
    ).toEqual<Place>({
      kind: "summary",
      top: 640,
      commentId: "c3",
      openFindings: open,
    });
  });

  it("takes the diff's chapter, focus and live anchor", () => {
    const anchor = { path: "b.ts", offset: 310 };
    expect(placeOf(ON_DIFF, { kind: "diff", anchor })).toEqual<Place>({
      kind: "diff",
      layerId: "layer-2",
      filePath: "b.ts",
      commentId: "c1",
      anchor,
    });
  });

  it("never lets one surface's reader answer for another", () => {
    // A reader left registered across the swap: the diff's anchor is not a place on a page, and
    // one page's pixel is not a place on the other.
    expect(placeOf(ON_GUIDE, { kind: "diff", anchor: { path: "a.ts", offset: 9 } })).toEqual(
      placeOf(ON_GUIDE, null),
    );
    expect(placeOf(ON_SUMMARY, { kind: "guide", top: 77 })).toEqual(placeOf(ON_SUMMARY, null));
    expect(placeOf(ON_DIFF, { kind: "guide", top: 77 })).toMatchObject({ anchor: null });
  });
});

describe("samePlace", () => {
  it("compares scroll too: the same chapter at two depths is two places", () => {
    expect(samePlace(diff("l", 10), diff("l", 10))).toBe(true);
    expect(samePlace(diff("l", 10), diff("l", 11))).toBe(false);
    expect(samePlace(DOC_DEEP, { kind: "guide", top: 3000 })).toBe(true);
    expect(samePlace(DOC_DEEP, DOC_TOP)).toBe(false);
    expect(samePlace(DOC_TOP, diff(null, 0))).toBe(false);
  });

  it("tells the two pages apart at the same pixel", () => {
    expect(samePlace(SUMMARY_DEEP, DOC_DEEP)).toBe(false);
    expect(samePlace(DOC_DEEP, SUMMARY_DEEP)).toBe(false);
    expect(
      samePlace(SUMMARY_DEEP, {
        kind: "summary",
        top: 3000,
        commentId: null,
        openFindings: new Set(),
      }),
    ).toBe(true);
    // The focused row is part of the place: Back to the Summary puts the reader on that row.
    expect(samePlace(SUMMARY_DEEP, { ...SUMMARY_DEEP, commentId: "c" })).toBe(false);
    expect(samePlace(diff(null, 0), SUMMARY_DEEP)).toBe(false);
  });

  it("tells the Summary's open rows apart by membership, not by the set's identity", () => {
    // The pixel was measured on those rows: the same pixel on other rows is another page height.
    const open = { ...SUMMARY_DEEP, openFindings: new Set(["a", "b"]) };
    expect(samePlace(open, { ...SUMMARY_DEEP, openFindings: new Set(["b", "a"]) })).toBe(true);
    expect(samePlace(open, { ...SUMMARY_DEEP, openFindings: new Set(["a"]) })).toBe(false);
    expect(samePlace(open, { ...SUMMARY_DEEP, openFindings: new Set(["a", "c"]) })).toBe(false);
  });

  it("tells chapter, file and focus apart, and an anchor from none", () => {
    expect(samePlace(diff("l", 10), diff("m", 10))).toBe(false);
    expect(samePlace(diff("l", 10, "a.ts"), diff("l", 10, "b.ts"))).toBe(false);
    const place = diff("l", 10);
    expect(samePlace(place, { ...place, commentId: "c" })).toBe(false);
    expect(samePlace(place, { ...place, anchor: null })).toBe(false);
    expect(samePlace({ ...place, anchor: null }, { ...place, anchor: null })).toBe(true);
  });
});

describe("recordStep", () => {
  it("pushes the place being left, nearest last", () => {
    const once = recordStep(NO_HISTORY, DOC_DEEP);
    const twice = recordStep(once, diff("l", 40));
    expect(twice).toEqual<History>({ back: [DOC_DEEP, diff("l", 40)], forward: [] });
  });

  it("truncates the forward stack — a new move after going back is a new branch", () => {
    const history: History = { back: [DOC_TOP], forward: [diff("l", 0)] };
    expect(recordStep(history, diff("m", 5))).toEqual<History>({
      back: [DOC_TOP, diff("m", 5)],
      forward: [],
    });
  });

  it("does not push a place identical to the one on top", () => {
    const history: History = { back: [DOC_DEEP], forward: [] };
    expect(recordStep(history, { kind: "guide", top: 3000 })).toBe(history);
  });

  it("pushes the Summary at the same pixel when other rows are open", () => {
    const history: History = { back: [SUMMARY_DEEP], forward: [] };
    const opened = { ...SUMMARY_DEEP, openFindings: new Set(["a"]) };
    expect(recordStep(history, opened).back).toEqual([SUMMARY_DEEP, opened]);
    expect(recordStep(history, { ...SUMMARY_DEEP, openFindings: new Set() })).toBe(history);
  });

  it("still drops the forward stack when the top is identical: the reader did navigate", () => {
    const history: History = { back: [DOC_DEEP], forward: [DOC_TOP] };
    expect(recordStep(history, DOC_DEEP)).toEqual<History>({ back: [DOC_DEEP], forward: [] });
  });

  it("keeps the newest HISTORY_LIMIT and lets the oldest fall off", () => {
    let history = NO_HISTORY;
    for (let step = 0; step < HISTORY_LIMIT + 5; step += 1) {
      history = recordStep(history, diff("l", step));
    }
    expect(history.back).toHaveLength(HISTORY_LIMIT);
    expect(history.back[0]).toEqual(diff("l", 5));
    expect(history.back.at(-1)).toEqual(diff("l", HISTORY_LIMIT + 4));
  });
});

describe("travel", () => {
  it("back pops the nearest entry and puts here on the forward stack; forward undoes it", () => {
    const history: History = { back: [DOC_DEEP, diff("l", 40)], forward: [] };
    const back = travel(history, diff("m", 900), "back");
    expect(back).toEqual({
      history: { back: [DOC_DEEP], forward: [diff("m", 900)] },
      to: diff("l", 40),
    });

    const forward = travel(back?.history ?? NO_HISTORY, diff("l", 55), "forward");
    // Here is recorded as the reader left it — 55, not the 40 they came back to.
    expect(forward).toEqual({
      history: { back: [DOC_DEEP, diff("l", 55)], forward: [] },
      to: diff("m", 900),
    });
  });

  it("moves over all three kinds of place, each restored as it was left", () => {
    const history: History = { back: [SUMMARY_DEEP, diff("l", 40)], forward: [] };
    const fromGuide = travel(history, DOC_DEEP, "back");
    expect(fromGuide).toEqual({
      history: { back: [SUMMARY_DEEP], forward: [DOC_DEEP] },
      to: diff("l", 40),
    });
    expect(travel(fromGuide?.history ?? NO_HISTORY, diff("l", 41), "back")).toEqual({
      history: { back: [], forward: [DOC_DEEP, diff("l", 41)] },
      to: SUMMARY_DEEP,
    });
  });

  it("skips entries identical to where the reader stands, so no press goes nowhere", () => {
    const history: History = { back: [DOC_DEEP, diff("l", 40), diff("l", 40)], forward: [] };
    expect(travel(history, diff("l", 40), "back")?.to).toEqual(DOC_DEEP);
  });

  it("is null with nowhere to go — an empty stack, or one holding only here", () => {
    expect(travel(NO_HISTORY, DOC_TOP, "back")).toBeNull();
    expect(travel(NO_HISTORY, DOC_TOP, "forward")).toBeNull();
    expect(travel({ back: [DOC_TOP], forward: [] }, DOC_TOP, "back")).toBeNull();
  });

  it("caps the stack it pushes onto", () => {
    const full = Array.from({ length: HISTORY_LIMIT }, (_, step) => diff("l", step));
    const result = travel({ back: [DOC_TOP], forward: full }, diff("x", 1), "back");
    expect(result?.history.forward).toHaveLength(HISTORY_LIMIT);
    expect(result?.history.forward.at(-1)).toEqual(diff("x", 1));
  });
});

describe("canTravel", () => {
  it("reads the stack in that direction", () => {
    const history: History = { back: [DOC_TOP], forward: [] };
    expect(canTravel(history, "back")).toBe(true);
    expect(canTravel(history, "forward")).toBe(false);
    expect(canTravel(NO_HISTORY, "back")).toBe(false);
  });
});
