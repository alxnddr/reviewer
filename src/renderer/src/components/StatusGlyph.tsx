import { useId, type ReactElement, type ReactNode } from "react";
import type { ReviewVerdict } from "../../../shared/review";
import type { SeverityGroup } from "@/lib/summary";
import { cn } from "@/lib/utils";

// The one vocabulary for severity and verdict: a shape that says the level on its own, so a
// greyscale or colour-blind read still works, and colour only on the glyphs that ask for attention.
// The words beside a glyph stay in plain ink.

type GlyphProps = {
  /** Edge in px; the glyph is drawn on a 14-unit grid. */
  size?: number;
  className?: string;
  /** The glyph's word, for a place that draws the glyph alone: it becomes the accessible name and
   * the native tooltip. Without it the glyph is decoration beside its word. */
  title?: string;
};

const DEFAULT_SIZE = 14;

// A rounded square with "!" knocked out (even-odd), Linear's urgent mark.
const ALERT_SQUARE =
  "M4 1h6a3 3 0 0 1 3 3v6a3 3 0 0 1-3 3H4a3 3 0 0 1-3-3V4a3 3 0 0 1 3-3z" +
  "M6.3 3.6h1.4v4.6H6.3z" +
  "M7 9.3a.85.85 0 1 1 0 1.7a.85.85 0 1 1 0-1.7z";

const ALERT_TRIANGLE =
  "M5.9 1.9a1.3 1.3 0 0 1 2.2 0l4.9 8.7a1.3 1.3 0 0 1-1.1 1.95H2.1a1.3 1.3 0 0 1-1.1-1.95z" +
  "M6.3 4.9h1.4v3.9H6.3z" +
  "M7 9.55a.8.8 0 1 1 0 1.6a.8.8 0 1 1 0-1.6z";

const BAR_X = [1.5, 5.75, 10] as const;
const BAR_WIDTH = 2.5;
const BAR_BOTTOM = 12.5;
const BAR_HEIGHTS = [4, 7, 10] as const;
const UNLIT_BAR_OPACITY = 0.3;

export function SeverityGlyph({
  severity,
  ...props
}: GlyphProps & { severity: SeverityGroup }): ReactElement {
  return (
    <Glyph {...props} ink={severityInk(severity)}>
      {severityShape(severity)}
    </Glyph>
  );
}

export function VerdictGlyph({
  verdict,
  ...props
}: GlyphProps & { verdict: ReviewVerdict }): ReactElement {
  const checkMask = useId();
  return (
    <Glyph {...props} ink={verdictInk(verdict)}>
      {verdictShape(verdict, checkMask)}
    </Glyph>
  );
}

/** The verdict as the page says it. */
export function verdictWord(verdict: ReviewVerdict): string {
  switch (verdict) {
    case "ready":
      return "Ready";
    case "caution":
      return "Caution";
    case "blocked":
      return "Blocked";
  }
}

function Glyph({
  size = DEFAULT_SIZE,
  className,
  title,
  ink,
  children,
}: GlyphProps & { ink: string; children: ReactNode }): ReactElement {
  return (
    <svg
      viewBox="0 0 14 14"
      width={size}
      height={size}
      fill="currentColor"
      className={cn("shrink-0", ink, className)}
      {...(title === undefined
        ? { "aria-hidden": true }
        : { role: "img", "aria-label": title })}
    >
      {title !== undefined && <title>{title}</title>}
      {children}
    </svg>
  );
}

function severityInk(severity: SeverityGroup): string {
  switch (severity) {
    case "blocking":
      return "text-destructive";
    case "important":
    case "minor":
      return "text-muted-foreground";
    case "unranked":
      return "text-text-faint";
  }
}

function severityShape(severity: SeverityGroup): ReactElement {
  switch (severity) {
    case "blocking":
      return <path fillRule="evenodd" d={ALERT_SQUARE} />;
    case "important":
      return <Bars lit={3} />;
    case "minor":
      return <Bars lit={1} />;
    case "unranked":
      return (
        <>
          {BAR_X.map((x) => (
            <rect key={x} x={x} y={6.25} width={BAR_WIDTH} height={1.5} rx={0.75} />
          ))}
        </>
      );
  }
}

function Bars({ lit }: { lit: number }): ReactElement {
  return (
    <>
      {BAR_X.map((x, index) => {
        const height = BAR_HEIGHTS[index] ?? 0;
        return (
          <rect
            key={x}
            x={x}
            y={BAR_BOTTOM - height}
            width={BAR_WIDTH}
            height={height}
            rx={0.75}
            opacity={index < lit ? 1 : UNLIT_BAR_OPACITY}
          />
        );
      })}
    </>
  );
}

function verdictInk(verdict: ReviewVerdict): string {
  switch (verdict) {
    case "ready":
      return "text-diff-add-fg";
    case "caution":
      return "text-warning";
    case "blocked":
      return "text-destructive";
  }
}

function verdictShape(verdict: ReviewVerdict, checkMask: string): ReactElement {
  switch (verdict) {
    case "ready":
      // A check is a stroke, which even-odd cannot knock out of a fill, so it is cut by a mask.
      return (
        <>
          <mask id={checkMask}>
            <rect width={14} height={14} fill="white" />
            <path
              d="M4.2 7.2l1.9 1.9 3.7-3.9"
              fill="none"
              stroke="black"
              strokeWidth={1.6}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </mask>
          <circle cx={7} cy={7} r={6} mask={`url(#${checkMask})`} />
        </>
      );
    case "caution":
      return <path fillRule="evenodd" d={ALERT_TRIANGLE} />;
    case "blocked":
      return <path fillRule="evenodd" d={ALERT_SQUARE} />;
  }
}
