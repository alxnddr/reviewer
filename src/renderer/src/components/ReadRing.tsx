import type { ReactElement } from "react";
import { countLabel } from "../../../shared/plural";
import { cn } from "@/lib/utils";
import type { ReadTally } from "@/lib/read-progress";

const SIZE = 12;
const CENTER = SIZE / 2;
const RADIUS = 4.4;
const STROKE = 1.6;

function arcPath(fraction: number): string {
  const angle = fraction * 2 * Math.PI;
  const x = CENTER + RADIUS * Math.sin(angle);
  const y = CENTER - RADIUS * Math.cos(angle);
  const largeArc = fraction > 0.5 ? 1 : 0;
  return `M ${CENTER} ${CENTER - RADIUS} A ${RADIUS} ${RADIUS} 0 ${largeArc} 1 ${x} ${y}`;
}

type ReadRingProps = {
  tally: ReadTally;
  label?: string | null;
  className?: string;
};

export function ReadRing({ tally, label = null, className }: ReadRingProps): ReactElement | null {
  if (tally.total === 0) {
    return null;
  }
  const fraction = tally.read / tally.total;
  const complete = tally.read === tally.total;

  return (
    <svg
      viewBox={`0 0 ${SIZE} ${SIZE}`}
      aria-hidden={label === null ? true : undefined}
      role={label === null ? undefined : "img"}
      aria-label={label ?? undefined}
      className={cn("size-3 shrink-0", ringTone(complete, fraction), className)}
    >
      {complete ? (
        <path
          d={`M 2.5 6.4 L 4.9 8.8 L 9.5 3.4`}
          fill="none"
          stroke="currentColor"
          strokeWidth={1.75}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      ) : (
        <>
          <circle
            cx={CENTER}
            cy={CENTER}
            r={RADIUS}
            fill="none"
            stroke="currentColor"
            strokeWidth={STROKE}
            opacity={0.3}
          />
          {fraction > 0 && (
            <path
              d={arcPath(fraction)}
              fill="none"
              stroke="currentColor"
              strokeWidth={STROKE}
              strokeLinecap="round"
            />
          )}
        </>
      )}
    </svg>
  );
}

export function readLabel(tally: ReadTally): string {
  return `${tally.read} of ${countLabel(tally.total, "file")} read`;
}

function ringTone(complete: boolean, fraction: number): string {
  if (complete) {
    return "text-foreground";
  }
  return fraction > 0 ? "text-text-muted" : "text-text-faint";
}
