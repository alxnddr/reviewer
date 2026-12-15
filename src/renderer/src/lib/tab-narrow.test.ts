import { describe, expect, it } from "vitest";
import { narrowTabs, restingWidths, type TabStripGeometry } from "./tab-narrow";

const STRIP: TabStripGeometry = { floor: 56, cap: 192, gap: 12, narrowBelow: 76 };

const START = 70;
const SESSION = 150;
const LONG = 300;

const CROWD = [START, ...Array.from({ length: 7 }, () => SESSION)];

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
    expect(restingWidths([LONG, 100], 262, STRIP)).toEqual([187.5, 62.5]);
  });

  it("freezes a tab at its cap and lets the rest take up what is left", () => {
    expect(restingWidths([LONG, 100], 302, STRIP)).toEqual([STRIP.cap, 98]);
  });

  it("freezes a tab at its floor and lets the rest give up what it could not", () => {
    expect(restingWidths([START, SESSION, SESSION], 284, STRIP)).toEqual([56, 102, 102]);
  });

  it("holds every tab at its floor once even the floors do not fit, and the strip scrolls", () => {
    expect(restingWidths(CROWD, 300, STRIP)).toEqual(CROWD.map(() => STRIP.floor));
  });
});

describe("narrowTabs", () => {
  it("keeps the close button on a start tab and a short-named session in an uncrowded strip", () => {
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
    expect(narrowTabs([LONG, LONG, LONG], 264, STRIP)).toEqual([false, false, false]);
  });
});
