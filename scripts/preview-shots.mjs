import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { chromium } from "playwright";

// Screenshots of the browser preview's seeded scenes (`src/renderer/src/dev/preview.ts`), for
// looking at a screen nobody has run the app to reach. It starts nothing: the preview server is
// the caller's, on the port `vite.preview.config.mts` pins (13580), so one server serves any
// number of runs and a run never leaves a process behind.
//
//   node scripts/preview-shots.mjs <outDir> <state[@hoverSelector]>...
//
// Each state is shot at 1440×900 and 1280×800, the two window sizes the app is most read at,
// as `<state>-<width>x<height>.png`. `@selector` hovers the first match before the shot, for a
// control that only appears on hover (a comment card's toolbar). A state the harness does not
// know fails the run rather than saving a screenshot of nothing.

const ORIGIN = "http://localhost:13580";
const VIEWPORTS = [
  { width: 1440, height: 900 },
  { width: 1280, height: 800 },
];

const [outArg, ...specs] = process.argv.slice(2);
if (outArg === undefined || specs.length === 0) {
  console.error("usage: node scripts/preview-shots.mjs <outDir> <state[@hoverSelector]>...");
  process.exitCode = 2;
} else {
  await shoot(resolve(outArg), specs);
}

async function shoot(outDir, states) {
  mkdirSync(outDir, { recursive: true });
  const browser = await chromium.launch();
  try {
    for (const spec of states) {
      const at = spec.indexOf("@");
      const state = at === -1 ? spec : spec.slice(0, at);
      const hover = at === -1 ? null : spec.slice(at + 1);
      for (const viewport of VIEWPORTS) {
        const page = await browser.newPage({ viewport, deviceScaleFactor: 2 });
        const unknown = [];
        page.on("console", (message) => {
          if (message.type() === "error" && message.text().startsWith("Unknown preview state")) {
            unknown.push(message.text());
          }
        });
        await page.goto(`${ORIGIN}/?state=${encodeURIComponent(state)}`, {
          waitUntil: "networkidle",
        });
        if (unknown.length > 0) {
          throw new Error(unknown.join("\n"));
        }
        if (hover !== null) {
          await page.locator(hover).first().hover();
        }
        // Past the hover's opacity transition and the diff worker's first highlight.
        await page.waitForTimeout(600);
        const file = join(outDir, `${state}-${viewport.width}x${viewport.height}.png`);
        await page.screenshot({ path: file });
        console.log(file);
        await page.close();
      }
    }
  } finally {
    await browser.close();
  }
}
