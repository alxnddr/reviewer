// Colour arithmetic a diagram is themed with, on plain `#rrggbb` strings and nothing else — shared
// because two sides theme diagrams: the window, which reads the reader's palette off the document
// (`lib/apply-settings.ts`'s `readPalette`) and hands it to mermaid (`lib/mermaid.ts`) and reladraw
// (`shared/reladraw.ts`'s `reladrawTheme`), and `rvw`, which draws reladraw previews in the app's
// light and dark palettes (`tools/diagram-previews.ts`) and has no document to read one off. One
// copy of the arithmetic, so a preview is the picture the reader is shown.

const PLAIN_COLOR = /^#[\da-f]{6}$/iu;

/** A colour a diagram library can be trusted with: `#rrggbb` and nothing else. That is the only
 * form `readPalette` produces, it is the form mermaid's colour library (khroma) cannot fail on —
 * it *throws* on the `oklch()` half the app's palette is written in — and it sits inside the
 * `[\d "#%(),.;A-Za-z]` pattern mermaid's own directive sanitizer holds a theme variable to,
 * which these never meet (they arrive by `initialize`), but a value that would not survive the
 * library's own filter has no business going in by the door beside it. Lower-cased. */
export function plainColor(value: string | undefined): string | null {
  return value !== undefined && PLAIN_COLOR.test(value) ? value.toLowerCase() : null;
}

function channels(hex: string): [number, number, number] {
  return [1, 3, 5].map((start) => Number.parseInt(hex.slice(start, start + 2), 16)) as [
    number,
    number,
    number,
  ];
}

/** `from` moved `amount` of the way to `to`, both `#rrggbb`. */
export function mixColors(from: string, to: string, amount: number): string {
  const a = channels(from);
  const b = channels(to);
  return `#${a
    .map((channel, index) => Math.round(channel + ((b[index] ?? channel) - channel) * amount))
    .map((channel) => channel.toString(16).padStart(2, "0"))
    .join("")}`;
}

/** WCAG relative luminance of a `#rrggbb`. */
function luminance(hex: string): number {
  const [red, green, blue] = channels(hex).map((channel) => {
    const value = channel / 255;
    return value <= 0.039_28 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

function contrast(a: string, b: string): number {
  const [light, dark] = [luminance(a), luminance(b)].toSorted((x, y) => y - x) as [number, number];
  return (light + 0.05) / (dark + 0.05);
}

/** Whichever of two inks reads better on `fill`. */
export function inkOn(fill: string, first: string, second: string): string {
  return contrast(fill, first) >= contrast(fill, second) ? first : second;
}
