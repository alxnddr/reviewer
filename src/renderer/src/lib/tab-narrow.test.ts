import { describe, expect, it } from "vitest";
import { narrowTabs, restingWidths, type TabStripGeometry } from "./tab-narrow";

/** The strip as the app lays it out: min-w-14, max-w-48, gap-3, and TabBar's NARROW_TAB_PX. */
const STRIP: TabStripGeometry = { floor: 56, cap: 192, gap: 12, narrowBelow: 76 };

/** "Start" is about 28px of text, and a tab's chrome with its button is 42px. */
const START = 70;
/** A session named like "reviewer · per-tab history". */
const SESSION = 150;
/** A name past the cap. */
const LONG = 300;

/** The owner's strip: a start tab among seven sessions. */
const CROWD = [START, ...Array.from({ length: 7 }, () => SESSION)];

/** The room every tab gets its asked width in. */
function roomFor(asked: readonly number[]): number {
  return (
    asked.reduce((total, width) => total + Math.min(width, STRIP.cap), 0) + 12 * (asked.length - 1)
  );
}

describe("restingWidths", () => {
  it("gives every tab its asked width, capped, when the strip has room", () => {
    expect(restingWidths([START, LONG], 1000, STRIP)).toEqual([START, STRIP.cap]);
  });

  it("shrinks each tab in proportion to its basis, a capped one from its basis and not its cap", () => {
    // 250 of room for bases 300 and 100: 150 to give up, 3 parts to 1.
    expect(restingWidths([LONG, 100], 262, STRIP)).toEqual([187.5, 62.5]);
  });

  it("freezes a tab at its cap and lets the rest take up what is left", () => {
    // 290 of room: the long tab would be 217.5, over the cap, so it holds 192 and the other 98.
    expect(restingWidths([LONG, 100], 302, STRIP)).toEqual([STRIP.cap, 98]);
  });

  it("freezes a tab at its floor and lets the rest give up what it could not", () => {
    // 260 of room for 70 + 150 + 150 = 370: proportionally the start tab would be 49.2,
    // under the floor, so it holds 56 and the sessions split the remaining 204.
    expect(restingWidths([START, SESSION, SESSION], 284, STRIP)).toEqual([56, 102, 102]);
  });

  it("holds every tab at its floor once even the floors do not fit, and the strip scrolls", () => {
    expect(restingWidths(CROWD, 300, STRIP)).toEqual(CROWD.map(() => STRIP.floor));
  });
});

describe("narrowTabs", () => {
  it("keeps the close button on a start tab and a short-named session in an uncrowded strip", () => {
    // A session named "api" is about 20px of text: 62 with its button, under the threshold.
    expect(narrowTabs([START, 62, SESSION], 1200, STRIP)).toEqual([false, false, false]);
  });

  it("drops the close button from every tab crowding squeezes under the threshold", () => {
    expect(narrowTabs(CROWD, 600, STRIP)).toEqual(CROWD.map(() => true));
  });

  it("gives the buttons back once the room returns: the answer carries no state", () => {
    const crowded = narrowTabs(CROWD, 600, STRIP);
    const roomy = narrowTabs(CROWD, roomFor(CROWD), STRIP);
    expect({ crowded, roomy }).toEqual({
      crowded: CROWD.map(() => true),
      roomy: CROWD.map(() => false),
    });
  });

  it("flips each tab once, at one room, as the strip widens a pixel at a time", () => {
    const flips = CROWD.map(() => 0);
    let previous = narrowTabs(CROWD, 200, STRIP);
    for (let room = 201; room <= roomFor(CROWD) + 50; room += 0.5) {
      const next = narrowTabs(CROWD, room, STRIP);
      for (const [index, narrow] of next.entries()) {
        if (narrow !== previous[index]) {
          flips[index] = (flips[index] ?? 0) + 1;
        }
      }
      previous = next;
    }
    expect({ flips, last: previous }).toEqual({
      flips: CROWD.map(() => 1),
      last: CROWD.map(() => false),
    });
  });

  it("keeps the button on a tab squeezed by less than a pixel", () => {
    // A start tab alone in 69.5px is half a pixel short of its asked 70.
    expect(narrowTabs([START], 69.5, STRIP)).toEqual([false]);
  });

  it("drops it from a tab under the threshold squeezed by more than a pixel", () => {
    expect(narrowTabs([START], 68.5, STRIP)).toEqual([true]);
  });

  it("keeps the button on a long name stopped at its cap, which is no squeeze worth the name", () => {
    expect(narrowTabs([LONG], 1000, STRIP)).toEqual([false]);
  });

  it("drops it from a long name crowded under the threshold, as before", () => {
    expect(narrowTabs([LONG, LONG, LONG], 200, STRIP)).toEqual([true, true, true]);
  });

  it("keeps the button on a long name crowded but still over the threshold", () => {
    // 3 × 300 into 3 × 80 + 24: each tab is 80 wide, under its ask, over the threshold.
    expect(narrowTabs([LONG, LONG, LONG], 264, STRIP)).toEqual([false, false, false]);
  });
});
