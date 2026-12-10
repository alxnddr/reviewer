import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { chromium } from "playwright";

// Screenshots of the browser preview's seeded scenes (`src/renderer/src/dev/preview.ts`), for
// looking at a screen nobody has run the app to reach. It starts nothing: the preview server is
// the caller's, on the port `vite.preview.config.mts` pins (13580), so one server serves any
// number of runs and a run never leaves a process behind. `PREVIEW_PORT` names another port, for
// a second server started with `--port` beside one already running (two checkouts at once).
//
//   node scripts/preview-shots.mjs [--dark] [--sizes 1280x800,800x500] <outDir> <state[@selector[|text]]>...
//
// Each state is shot at 1440×900 and 1280×800, the two window sizes the app is most read at,
// or at the sizes `--sizes` names (800×500 is the smallest window the app allows), as
// `<state>-<width>x<height>.png`. `@selector` hovers the first match before the shot, for a
// control that only appears on hover (a comment card's toolbar); `@selector|text` types `text`
// into it instead, for a state only a typed query reaches (the start screen's search); and
// `@selector!` clicks it, for a state only a press reaches (a menu open). `--dark`
// shoots under a dark system appearance, which the app's default theme follows, as
// `<state>-<width>x<height>-dark.png`. A state the harness does not know fails the run rather than
// saving a screenshot of nothing.

const ORIGIN = `http://localhost:${process.env.PREVIEW_PORT ?? "13580"}`;
const DEFAULT_VIEWPORTS = [
  { width: 1440, height: 900 },
  { width: 1280, height: 800 },
];

const args = process.argv.slice(2);
const darkAt = args.indexOf("--dark");
const dark = darkAt !== -1;
if (dark) {
  args.splice(darkAt, 1);
}
const sizesAt = args.indexOf("--sizes");
const viewports =
  sizesAt === -1
    ? DEFAULT_VIEWPORTS
    : (args.splice(sizesAt, 2)[1] ?? "").split(",").map((size) => {
        const [width, height] = size.split("x").map(Number);
        return { width, height };
      });
const [outArg, ...specs] = args;
if (
  outArg === undefined ||
  specs.length === 0 ||
  viewports.some(({ width, height }) => !(width > 0 && height > 0))
) {
  console.error(
    "usage: node scripts/preview-shots.mjs [--dark] [--sizes WxH,...] <outDir> <state[@selector[|text|!]]>...",
  );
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
      const target = at === -1 ? null : spec.slice(at + 1);
      const bar = target === null ? -1 : target.indexOf("|");
      const clicks = target?.endsWith("!") ?? false;
      const plain = clicks ? target.slice(0, -1) : target;
      const selector = bar === -1 ? plain : target.slice(0, bar);
      const text = bar === -1 ? null : target.slice(bar + 1);
      for (const viewport of viewports) {
        const page = await browser.newPage({
          viewport,
          deviceScaleFactor: 2,
          colorScheme: dark ? "dark" : "light",
        });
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
        if (selector !== null && text !== null) {
          await page.locator(selector).first().fill(text);
        } else if (selector !== null && clicks) {
          // Clicked, then scrolled to the top of its scroller, so what the click opened below it
          // is in the frame; unless the click took the control away (Notify me goes once
          // pressed), when there is nothing to scroll to.
          await page.locator(selector).first().click();
          await page
            .locator(selector)
            .evaluateAll((found) => found[0]?.scrollIntoView({ block: "start" }));
        } else if (selector !== null) {
          await page.locator(selector).first().hover();
        }
        // Past the hover's opacity transition and the diff worker's first highlight.
        await page.waitForTimeout(600);
        const suffix = dark ? "-dark" : "";
        const file = join(outDir, `${state}-${viewport.width}x${viewport.height}${suffix}.png`);
        await page.screenshot({ path: file });
        console.log(file);
        await page.close();
      }
    }
  } finally {
    await browser.close();
  }
}
