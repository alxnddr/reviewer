import { clamp } from "../../../shared/clamp";

export type TabStripGeometry = {
  floor: number;
  cap: number;
  gap: number;
  narrowBelow: number;
};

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
  const frozen = asked.map((basis) => basis < floor);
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

const SQUEEZE_SLACK_PX = 1;

const VIOLATION_EPSILON_PX = 1e-6;

function sum(values: readonly number[]): number {
  return values.reduce((total, value) => total + value, 0);
}
