import { clamp } from "../../../shared/clamp";

// Which tabs in the title-bar strip are too squeezed to hold their close button. Pure, so the rule
// can be tested without a DOM; `components/TabBar.tsx` measures the inputs and applies the answer
// — to inactive tabs only (the active one always keeps its button), and a narrow tab still shows
// its button under the pointer (index.css).
//
// A tab drops its button when crowding has squeezed it below both the width its name asks for
// and `narrowBelow`: a short name (a start tab) is under the threshold at its natural width, and
// must keep its button in an uncrowded strip.
//
// The rule used to read each tab's own laid-out width. That width depends on the answer: a tab
// without its button also gives back the padding that held it, so its width falls to name + 22px.
// For a name under about 54px that is under the threshold and under name + 41px, so a tab
// squeezed once (a crowded strip, or the window's first layout before it maximized) read as
// squeezed for ever, and the start tab lost its close button for good. So the inputs here are
// only things the answer cannot move: each tab's width with its button, and the room the strip
// has. Taking the answer away and putting it back changes nothing, so there is no state to carry
// and no threshold to flip back and forth across.

/** The strip's layout as CSS states it, read off the laid-out elements so a change to the class
 * list cannot drift from a copy kept here. */
export type TabStripGeometry = {
  /** A tab's `min-width`: the floor it shrinks to before the strip scrolls. */
  floor: number;
  /** A tab's `max-width`: the cap a long name stops at. */
  cap: number;
  /** The strip's gap between two tabs. */
  gap: number;
  /** Below this width a tab's close button costs more of its name than it returns. */
  narrowBelow: number;
};

/** Each tab's width when tabs asking for `asked` share `room`, every tab holding its close button.
 * This is CSS flexbox's resolution of flexible lengths (css-flexbox-1 §9.7) for what a tab is:
 * `flex-shrink: 1`, a basis of its content width, clamped to `[floor, cap]`, never growing. Each
 * tab gives up room in proportion to its basis; a tab that hits its floor or cap is frozen there,
 * and the rest share what is left, until nothing moves. Past every tab's floor the widths stay at
 * the floor and the strip scrolls. */
export function restingWidths(
  asked: readonly number[],
  room: number,
  geometry: TabStripGeometry,
): number[] {
  const { floor, cap, gap } = geometry;
  const available = room - gap * Math.max(asked.length - 1, 0);
  const widths = asked.map((basis) => clamp(basis, floor, cap));
  if (sum(widths) <= available) {
    return widths;
  }
  // A tab whose basis is under its floor is held at the floor from the start: shrinking can only
  // push it further under.
  const frozen = asked.map((basis) => basis < floor);
  // Each round freezes at least one tab or ends, so this terminates within `asked.length` rounds.
  for (;;) {
    const open = asked.flatMap((basis, index) =>
      frozen[index] === true ? [] : [{ basis, index }],
    );
    if (open.length === 0) {
      return widths;
    }
    const held = sum(widths.filter((_, index) => frozen[index] === true));
    const bases = sum(open.map((tab) => tab.basis));
    const free = available - held - bases;
    let violation = 0;
    const moved = open.map(({ basis, index }) => {
      const flexed = basis + (free * basis) / bases;
      const width = clamp(flexed, floor, cap);
      widths[index] = width;
      violation += width - flexed;
      return { index, pushed: width - flexed };
    });
    if (Math.abs(violation) < VIOLATION_EPSILON_PX) {
      return widths;
    }
    for (const { index, pushed } of moved) {
      if (violation > 0 ? pushed > 0 : pushed < 0) {
        frozen[index] = true;
      }
    }
  }
}

/** Whether each tab drops its close button: squeezed, with the button's room counted, below both
 * what its name asks for and `narrowBelow`. `asked` is each tab's width with its button; `room` is
 * what the strip may take of the title bar. Neither moves when a tab drops its button. */
export function narrowTabs(
  asked: readonly number[],
  room: number,
  geometry: TabStripGeometry,
): boolean[] {
  return restingWidths(asked, room, geometry).map(
    (width, index) =>
      width < geometry.narrowBelow && width < (asked[index] ?? 0) - SQUEEZE_SLACK_PX,
  );
}

/** A tab within a pixel of its asked width is not squeezed: layout rounds to 1/64px, and the name
 * width is read off a Range, so the two sides of the comparison can disagree by a fraction. */
const SQUEEZE_SLACK_PX = 1;

/** Floating-point residue below which the clamps moved nothing. */
const VIOLATION_EPSILON_PX = 1e-6;

function sum(values: readonly number[]): number {
  return values.reduce((total, value) => total + value, 0);
}
