import { SETTINGS_DEFAULTS } from "../../../shared/settings";

type LocalFont = { readonly family: string };

type FontQueryingWindow = Window & {
  queryLocalFonts?: () => Promise<readonly LocalFont[]>;
};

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
