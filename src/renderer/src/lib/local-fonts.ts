import { SETTINGS_DEFAULTS } from "../../../shared/settings";

type LocalFont = { readonly family: string };

// queryLocalFonts is not in lib.dom yet.
type FontQueryingWindow = Window & {
  queryLocalFonts?: () => Promise<readonly LocalFont[]>;
};

// queryLocalFonts has no monospace flag, so each family is measured on a canvas. The space run
// catches a symbol font, which draws every letter as the same missing-glyph box.
const RUNS = [
  "iiiiiiiiiiiiiiiiiiii",
  "WWWWWWWWWWWWWWWWWWWW",
  "....................",
  "                    ",
];

function isMonospace(context: CanvasRenderingContext2D, family: string): boolean {
  context.font = `16px "${family.replaceAll('"', "")}"`;
  const widths = RUNS.map((run) => context.measureText(run).width);
  const first = widths[0] ?? 0;
  return first > 0 && widths.every((width) => Math.abs(width - first) < 0.5);
}

export async function listMonospaceFonts(): Promise<string[]> {
  const query = (window as FontQueryingWindow).queryLocalFonts;
  const bundled = SETTINGS_DEFAULTS.diffFontFamily;
  if (query === undefined) {
    return [bundled];
  }
  let faces: readonly LocalFont[];
  try {
    faces = await query.call(window);
  } catch (error) {
    console.error("Installed fonts could not be listed:", error);
    return [bundled];
  }
  const context = document.createElement("canvas").getContext("2d");
  if (context === null) {
    return [bundled];
  }
  const families = [...new Set(faces.map((face) => face.family))]
    .filter((family) => family !== bundled && isMonospace(context, family))
    .toSorted((a, b) => a.localeCompare(b));
  return [bundled, ...families];
}
