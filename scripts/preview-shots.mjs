import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { chromium } from "playwright";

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
      const { state, action } = parseSpec(spec);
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
        await act(page, action);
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

function parseSpec(spec) {
  const at = spec.indexOf("@");
  const state = at === -1 ? spec : spec.slice(0, at);
  const target = at === -1 ? null : spec.slice(at + 1);
  const bar = target === null ? -1 : target.indexOf("|");
  const clicks = target?.endsWith("!") ?? false;
  const plain = clicks ? target.slice(0, -1) : target;
  const selector = bar === -1 ? plain : target.slice(0, bar);
  const text = bar === -1 ? null : target.slice(bar + 1);
  return { state, action: { selector, text, clicks } };
}

async function act(page, { selector, text, clicks }) {
  if (selector === null) {
    return;
  }
  if (text !== null) {
    await page.locator(selector).first().fill(text);
  } else if (clicks) {
    await page.locator(selector).first().click();
    await page
      .locator(selector)
      .evaluateAll((found) => found[0]?.scrollIntoView({ block: "start" }));
  } else {
    await page.locator(selector).first().hover();
  }
}
