type Step = { unit: Intl.RelativeTimeFormatUnit; seconds: number };

const STEPS: Step[] = [
  { unit: "year", seconds: 365 * 24 * 3600 },
  { unit: "month", seconds: 30 * 24 * 3600 },
  { unit: "day", seconds: 24 * 3600 },
  { unit: "hour", seconds: 3600 },
  { unit: "minute", seconds: 60 },
];

export function shortAge(iso: string, now: Date): string {
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) {
    return "";
  }
  const elapsedSeconds = Math.max(0, Math.floor((now.getTime() - then) / 1000));
  for (const step of STEPS) {
    if (elapsedSeconds >= step.seconds) {
      return `${Math.floor(elapsedSeconds / step.seconds)}${SHORT_UNITS[step.unit] ?? ""}`;
    }
  }
  return "now";
}

const SHORT_UNITS: Partial<Record<Intl.RelativeTimeFormatUnit, string>> = {
  year: "y",
  month: "mo",
  day: "d",
  hour: "h",
  minute: "m",
};

const ABSOLUTE = new Intl.DateTimeFormat("en", {
  day: "numeric",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

export function absoluteTime(iso: string): string {
  const then = new Date(iso);
  return Number.isNaN(then.getTime()) ? "" : ABSOLUTE.format(then);
}
