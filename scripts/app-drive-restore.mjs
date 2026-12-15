import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { clickMenu, emitReview, focusWindow, git, until } from "./app-drive-lib.mjs";
import { postingFixture, postingTable, walkToFirstComment } from "./app-drive-fixtures.mjs";

const RESTORE_TOLERANCE_PX = 48;

function diffScrollTop(page) {
  return page.evaluate(() => {
    const region = document.querySelector('[role="region"][aria-label="Diff"]');
    return region === null ? null : Math.round(region.scrollTop);
  });
}

async function pointAtDiff(page) {
  const box = await page.locator('[role="region"][aria-label="Diff"]').boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
}

async function wheelTo(page, delta) {
  await pointAtDiff(page);
  await page.mouse.wheel(0, -100_000);
  await page.waitForTimeout(400);
  await page.mouse.wheel(0, delta);
  await page.waitForTimeout(1500);
  return diffScrollTop(page);
}

async function activateTab(tab) {
  await tab.click();
  return (
    (await until(async () =>
      (await tab.getAttribute("aria-selected")) === "true" ? true : null,
    )) === true
  );
}

async function scrollSeries(page, times) {
  const start = Date.now();
  const seen = [];
  for (const at of times) {
    const left = at - (Date.now() - start);
    if (left > 0) {
      await page.waitForTimeout(left);
    }
    seen.push({ at, scrollTop: await diffScrollTop(page) });
  }
  return seen;
}

function heldAt(seen, want, from, tolerance) {
  return seen
    .filter((sample) => sample.at >= from)
    .every((sample) => sample.scrollTop !== null && Math.abs(sample.scrollTop - want) <= tolerance);
}

function longFixture(fixtures) {
  const kept = fixtures.shared.get("long");
  if (kept !== undefined) {
    return kept;
  }
  const path = join(fixtures.scratch, "long-repo");
  mkdirSync(path, { recursive: true });
  git(path, "init", "-q", "-b", "main");
  const files = ["a.ts", "b.ts", "c.ts", "d.ts", "e.ts", "f.ts"];
  const write = (line) => {
    for (const file of files) {
      const lines = Array.from({ length: 70 }, (_, n) => line(file.slice(0, 1), n));
      writeFileSync(join(path, file), `${lines.join("\n")}\n`);
    }
  };
  write((name, n) => `export const ${name}${n} = ${n};`);
  git(path, "add", ".");
  git(path, "commit", "-q", "-m", "base");
  const base = git(path, "rev-parse", "HEAD");
  git(path, "checkout", "-q", "-b", "feature");
  write((name, n) => `export const ${name}${n} = ${n} + 1; // changed`);
  git(path, "add", ".");
  git(path, "commit", "-q", "-m", "feature");
  const head = git(path, "rev-parse", "HEAD");
  const draft = {
    overview: { title: "Six long files", body: "Every line of six files changed." },
    comments: [
      { file: "a.ts", side: "additions", startLine: 5, endLine: 5, body: "The first comment." },
      { file: "d.ts", side: "additions", startLine: 20, endLine: 20, body: "The second comment." },
    ],
    layers: [],
  };
  const repo = { path, base, head };
  const made = {
    repo,
    artifact: emitReview({ scratch: fixtures.scratch, rvwHome: fixtures.rvwHome, repo }, draft, []),
  };
  fixtures.shared.set("long", made);
  return made;
}

function diffRestore({ standIn, settings, argv, at }) {
  return {
    ...(standIn === undefined ? {} : { standIn }),
    settings,
    argv,
    run: async (run) => {
      await run.page.locator('[data-doc-page="summary"]').first().waitFor();
      const diff = run.page.locator('[role="region"][aria-label="Diff"]');
      await run.page.keyboard.press("o");
      await until(async () => ((await diff.count()) > 0 ? true : null));
      await walkToFirstComment(run.page);
      const tabs = run.page.getByRole("tab");
      const selected = await tabs.evaluateAll((all) =>
        all.findIndex((tab) => tab.getAttribute("aria-selected") === "true"),
      );
      const reviewTab = tabs.nth(selected);
      const saved = await wheelTo(run.page, at);
      run.observe("saved", saved);
      run.check(
        `the wheel takes the diff ${at}px down (the fixture scrolls)`,
        saved !== null && Math.abs(saved - at) <= 4,
        saved,
      );
      await run.page.getByRole("button", { name: "New tab", exact: true }).click();
      await run.page.waitForTimeout(800);
      const back = await activateTab(reviewTab);
      const afterTab = await scrollSeries(run.page, [100, 500, 1500, 3000]);
      run.observe("afterTab", { back, afterTab });
      run.check(
        "after a switch to another tab and back, the diff is where the reader left it",
        back && heldAt(afterTab, saved, 500, RESTORE_TOLERANCE_PX),
        { back, saved, afterTab },
      );
      await run.shot("after-tab");

      const restored = afterTab.at(-1).scrollTop;
      await activateTab(run.page.getByRole("tab", { name: /^Start/u }));
      await run.page.waitForTimeout(800);
      await activateTab(reviewTab);
      await run.page.waitForTimeout(250);
      const restoredAgain = await diffScrollTop(run.page);
      run.check(
        "a second switch away and back lands where the first did: the saved place does not climb",
        restoredAgain !== null && Math.abs(restoredAgain - restored) <= 4,
        { restored, restoredAgain },
      );
      await pointAtDiff(run.page);
      await run.page.mouse.wheel(0, -120);
      await run.page.waitForTimeout(300);
      const wheeled = await diffScrollTop(run.page);
      const afterWheel = await scrollSeries(run.page, [500, 1500, 3000]);
      run.observe("wheelAfterRestore", { restored, restoredAgain, wheeled, afterWheel });
      run.check(
        "a wheel 250 ms after a restore moves the diff, and it stays where the wheel left it",
        wheeled !== null && wheeled < restored - 40 && heldAt(afterWheel, wheeled, 0, 4),
        { restored, wheeled, afterWheel },
      );

      const top = await wheelTo(run.page, 0);
      await activateTab(run.page.getByRole("tab", { name: /^Start/u }));
      await run.page.waitForTimeout(800);
      await activateTab(reviewTab);
      const afterTop = await scrollSeries(run.page, [100, 500, 1500, 3000]);
      run.observe("afterTabAtTop", { top, afterTop });
      run.check(
        "scrolled to the top while the first file is the focused one, a switch away and back leaves it at the top",
        top === 0 && heldAt(afterTop, 0, 500, 4),
        { top, afterTop },
      );

      const savedForRelaunch = await wheelTo(run.page, at);
      await run.page.waitForTimeout(1500);
      await run.relaunch();
      const { page } = run;
      await until(async () =>
        (await page.locator('[role="region"][aria-label="Diff"]').count()) > 0 ||
        (await page.locator('[data-doc-page="summary"]').count()) > 0
          ? true
          : null,
      );
      if ((await page.locator('[data-doc-page="summary"]').count()) > 0) {
        await page.keyboard.press("o");
      }
      const afterRelaunch = await scrollSeries(page, [100, 1000, 3000]);
      run.observe("afterRelaunch", { savedForRelaunch, afterRelaunch });
      run.check(
        "after a relaunch, the diff is where the reader left it",
        heldAt(afterRelaunch, savedForRelaunch, 1000, RESTORE_TOLERANCE_PX),
        { savedForRelaunch, afterRelaunch },
      );
      await run.shot("after-relaunch");
    },
  };
}

function docScrollTop(page) {
  return page.evaluate(() => {
    const doc = document.querySelector('[data-doc-page="guide"]');
    return doc === null ? null : Math.round(doc.scrollTop);
  });
}

function travelButtons(page) {
  return page.evaluate(() => {
    const enabled = (label) => {
      const button = document.querySelector(`button[aria-label="${label}"]`);
      return button === null ? null : !button.disabled;
    };
    return { back: enabled("Back"), forward: enabled("Forward") };
  });
}

const DOC_RETURN_TOLERANCE_PX = 4;

function topLine(page) {
  return page.evaluate(() => {
    const region = document.querySelector('[role="region"][aria-label="Diff"]');
    if (region === null) {
      return null;
    }
    const box = region.getBoundingClientRect();
    const edge = box.top + 60;
    const roots = [region];
    for (let index = 0; index < roots.length; index += 1) {
      for (const element of roots[index].querySelectorAll("*")) {
        if (element.shadowRoot !== null) {
          roots.push(element.shadowRoot);
        }
      }
    }
    let first = null;
    for (const root of roots) {
      for (const row of root.querySelectorAll("[data-line]")) {
        const rect = row.getBoundingClientRect();
        const text = row.textContent?.trim() ?? "";
        if (
          rect.bottom > edge &&
          rect.left >= box.left + box.width / 2 &&
          /^export const \w+ = /u.test(text) &&
          (first === null || rect.top < first.top)
        ) {
          first = { top: rect.top, text };
        }
      }
    }
    return first === null ? null : { text: first.text, top: Math.round(first.top - box.top) };
  });
}

async function lineSeries(page, times) {
  const start = Date.now();
  const seen = [];
  for (const at of times) {
    const left = at - (Date.now() - start);
    if (left > 0) {
      await page.waitForTimeout(left);
    }
    seen.push({ at, line: await topLine(page), scrollTop: await diffScrollTop(page) });
  }
  return seen;
}

const TOP_LINE_TOLERANCE_PX = 4;

function lineHeld(seen, want, from) {
  return (
    want !== null &&
    seen
      .filter((sample) => sample.at >= from)
      .every(
        (sample) =>
          sample.line !== null &&
          sample.line.text === want.text &&
          Math.abs(sample.line.top - want.top) <= TOP_LINE_TOLERANCE_PX,
      )
  );
}

function historyFixture(fixtures) {
  const kept = fixtures.shared.get("history");
  if (kept !== undefined) {
    return kept;
  }
  const { repo } = longFixture(fixtures);
  const paragraphs = Array.from(
    { length: 40 },
    (_, n) =>
      `Paragraph ${n + 1}: every line of the six files gains one, and the comments mark the two places where that is worth a second look.`,
  );
  const draft = {
    overview: { title: "Six long files, a long overview", body: paragraphs.join("\n\n") },
    comments: [
      { file: "a.ts", side: "additions", startLine: 5, endLine: 5, body: "The first comment." },
      { file: "d.ts", side: "additions", startLine: 20, endLine: 20, body: "The second comment." },
    ],
    layers: [],
  };
  const made = {
    artifact: emitReview({ scratch: fixtures.scratch, rvwHome: fixtures.rvwHome, repo }, draft, []),
  };
  fixtures.shared.set("history", made);
  return made;
}

const HISTORY_DOC_AT = 1200;

const HISTORY_DIFF_AT = 3000;

const HISTORY = {
  settings: () => ({}),
  argv: (fixtures) => [historyFixture(fixtures).artifact],
  run: async (run) => {
    const { page } = run;
    const doc = page.locator('[data-doc-page="guide"]');
    const diff = page.locator('[role="region"][aria-label="Diff"]');
    await page.locator('[data-doc-page="summary"]').first().waitFor();
    const atStart = await travelButtons(page);
    run.observe("buttonsAtStart", atStart);
    run.check(
      "a review tab opens on its Summary with Back and Forward drawn and both disabled",
      atStart.back === false && atStart.forward === false,
      atStart,
    );

    await page.keyboard.press("Shift+O");
    await doc.first().waitFor();
    const onGuide = await travelButtons(page);
    run.check(
      "⇧O opens the Guide as a step: Back is enabled and Forward is not",
      onGuide.back === true && onGuide.forward === false,
      onGuide,
    );

    const docBox = await doc.first().boundingBox();
    await page.mouse.move(docBox.x + docBox.width / 2, docBox.y + docBox.height / 2);
    await page.mouse.wheel(0, HISTORY_DOC_AT);
    await page.waitForTimeout(800);
    const docLeft = await docScrollTop(page);
    run.check(
      `the wheel takes the Guide about ${HISTORY_DOC_AT}px down (the fixture scrolls)`,
      docLeft !== null && docLeft >= HISTORY_DOC_AT / 2,
      docLeft,
    );

    await until(async () => {
      await page.keyboard.press("n");
      await page.waitForTimeout(300);
      return (await diff.count()) > 0 ? true : null;
    });
    const stepper = page.getByRole("button", { name: "Stop navigating comments" });
    if ((await stepper.count()) > 0) {
      await stepper.first().click();
    }
    await page.waitForTimeout(2000);
    const inDiff = await travelButtons(page);
    run.check(
      "after n into the diff, Back is enabled and Forward is not",
      inDiff.back === true && inDiff.forward === false,
      inDiff,
    );
    const diffLeft = await wheelTo(page, HISTORY_DIFF_AT);
    run.check(
      `the wheel takes the diff ${HISTORY_DIFF_AT}px down (the fixture scrolls)`,
      diffLeft !== null && Math.abs(diffLeft - HISTORY_DIFF_AT) <= 4,
      diffLeft,
    );
    const lineLeft = await topLine(page);
    run.observe("diffLeft", { scrollTop: diffLeft, line: lineLeft });
    run.check(
      "a code line is at the top of the diff where the wheel left it",
      lineLeft !== null,
      lineLeft,
    );
    await run.shot("diff-left");

    await page.keyboard.press("Shift+O");
    await doc.first().waitFor();

    await page.getByRole("button", { name: "Back", exact: true }).click();
    await diff.first().waitFor();
    const diffBack = await lineSeries(page, [100, 500, 1500, 3000]);
    run.observe("diffAfterBack", { lineLeft, diffBack });
    run.check(
      "Back from the Guide puts the line the reader left at the top of the diff back there, and it stays",
      lineHeld(diffBack, lineLeft, 500),
      { lineLeft, diffBack },
    );
    await run.shot("diff-after-back");

    await page.getByRole("button", { name: "Back", exact: true }).click();
    await doc.first().waitFor();
    const docBack = await until(async () => {
      const top = await docScrollTop(page);
      return top !== null && top > 0 ? top : null;
    });
    const atFirst = await travelButtons(page);
    run.observe("docAfterBack", { docLeft, docBack, buttons: atFirst });
    run.check(
      "a second Back returns the Guide to the pixel it was left at",
      docBack !== null && Math.abs(docBack - docLeft) <= DOC_RETURN_TOLERANCE_PX,
      { docLeft, docBack },
    );
    run.check(
      "on the Guide again, Back (the Summary) and Forward are both enabled",
      atFirst.back === true && atFirst.forward === true,
      atFirst,
    );
    await run.shot("doc-after-back");

    await focusWindow(run);
    const clicked = await clickMenu(run.app, ["Go", "Forward"]);
    await diff.first().waitFor();
    const diffForward = await lineSeries(page, [100, 500, 1500, 3000]);
    run.observe("diffAfterForward", { clicked, diffForward });
    run.check(
      "Go ▸ Forward returns to the diff with the same line at the top",
      clicked && lineHeld(diffForward, lineLeft, 500),
      { clicked, lineLeft, diffForward },
    );
    await run.shot("diff-after-forward");
  },
};

export const RESTORE_SCENARIOS = {
  "diff-restore-short": diffRestore({
    standIn: (fixtures) => postingTable(postingFixture(fixtures)),
    settings: () => ({}),
    argv: (fixtures) => [postingFixture(fixtures).artifact],
    at: 250,
  }),
  "diff-restore-long": diffRestore({
    settings: () => ({}),
    argv: (fixtures) => [longFixture(fixtures).artifact],
    at: 3000,
  }),
  history: HISTORY,
};
