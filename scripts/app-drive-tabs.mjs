import { DRAFT, emitReview, until } from "./app-drive-lib.mjs";

// The title-bar tab strip, driven in the built app by `app-drive.mjs`, whose header says how
// every launch is isolated (scratch HOME, userData and RVW_HOME; no gh; nothing reaches GitHub).
//
//   tab-close  a review with a long title, a review titled "docs" and a start tab: uncrowded,
//              the start tab and the "docs" tab show their close buttons. Fifteen more start
//              tabs crowd the strip, and both drop their buttons; middle-clicking the fifteen
//              closed gives both buttons back. Then the window is narrowed to the app's minimum
//              width with the start tabs opened again, and widened back with them closed: the
//              buttons go and come back the same way. A tab "shows its button" when its
//              `data-narrow` is false and its `[data-tab-close]` is displayed.

/** A review whose tab name is short: under the narrow threshold with its button, like "Start",
 * but over the floor with it, so crowding squeezes it. */
const SHORT_TITLE = "docs";
const SHORT_DRAFT = { ...DRAFT, overview: { ...DRAFT.overview, title: SHORT_TITLE } };

/** Start tabs opened on top of the first, enough to crowd a 1280px window's strip past the
 * threshold. */
const CROWDING_TABS = 15;
/** How long the strip is given to settle after a change before what it shows is read as final. */
const SETTLE_MS = 3000;
const MIN_WINDOW = { width: 800, height: 500 };
const DRIVER_WINDOW = { width: 1280, height: 800 };

/** Every tab as the strip draws it, and whether the strip overflows. */
function stripState(page) {
  return page.evaluate(() => {
    const strip = document.querySelector('[role="tablist"]');
    const tabs = [...document.querySelectorAll("[data-tab]")].map((tab) => {
      const close = tab.querySelector("[data-tab-close]");
      return {
        id: tab.id,
        name: tab.querySelector("[data-tab-title]")?.textContent ?? null,
        narrow: tab.dataset.narrow === "true",
        closeShown: close !== null && getComputedStyle(close).display !== "none",
        width: Math.round(tab.getBoundingClientRect().width * 10) / 10,
      };
    });
    return {
      tabs,
      overflows: strip === null ? null : strip.scrollWidth > strip.clientWidth + 1,
      window: window.innerWidth,
    };
  });
}

/** The first start tab and the "docs" tab, from a strip state. */
function watched(state) {
  return {
    start: state.tabs.find((tab) => tab.name === "Start") ?? null,
    short: state.tabs.find((tab) => tab.name === SHORT_TITLE) ?? null,
  };
}

function showsButton(tab) {
  return tab !== null && !tab.narrow && tab.closeShown;
}

function dropsButton(tab) {
  return tab !== null && tab.narrow && !tab.closeShown;
}

/** The strip state once `want` holds for the watched tabs, or the last state read when it does
 * not within `SETTLE_MS`, with whether it held. */
async function stripWhen(page, want) {
  const held = await until(async () => {
    const state = await stripState(page);
    const { start, short } = watched(state);
    return want(start) && want(short) ? state : null;
  }, SETTLE_MS);
  return held === null
    ? { held: false, state: await stripState(page) }
    : { held: true, state: held };
}

async function openStartTabs(page, count) {
  const plus = page.getByRole("button", { name: "New tab" });
  for (let opened = 0; opened < count; opened += 1) {
    await plus.click();
  }
}

/** Middle-click every start tab but the first closed, the way a reader closes a tab whose button
 * is gone. */
async function closeExtraStartTabs(page) {
  for (;;) {
    const starts = page.locator('[data-tab][id^="start-tab-"]');
    if ((await starts.count()) <= 1) {
      return;
    }
    await starts.last().click({ button: "middle" });
  }
}

function resize(app, size) {
  return app.evaluate(({ BrowserWindow }, wanted) => {
    BrowserWindow.getAllWindows()[0]?.setSize(wanted.width, wanted.height);
  }, size);
}

export const TAB_SCENARIOS = {
  "tab-close": {
    settings: () => ({}),
    argv: (fixtures) => [fixtures.plainArtifact],
    run: async (run) => {
      await resize(run.app, DRIVER_WINDOW);
      await run.page.getByRole("button", { name: "Review the diff" }).waitFor();
      const shortArtifact = emitReview(
        run.fixtures.scratch,
        run.fixtures.rvwHome,
        run.fixtures.repo,
        SHORT_DRAFT,
        [],
      );
      await run.relaunch({ argv: [shortArtifact] });
      await resize(run.app, DRIVER_WINDOW);
      await run.page.locator("[data-tab]", { hasText: SHORT_TITLE }).waitFor();
      await openStartTabs(run.page, 1);

      const results = {};
      const step = async (label, claim, want) => {
        const { held, state } = await stripWhen(run.page, want);
        results[label] = { held, state };
        run.observe(label, state);
        run.check(`${label}: ${claim}`, held, watched(state));
        await run.shot(label);
      };
      await step(
        "uncrowded",
        "the start tab and the short-named tab show their close buttons",
        showsButton,
      );

      await openStartTabs(run.page, CROWDING_TABS);
      await step("crowded", "both drop their close buttons", dropsButton);
      const crowded = results["crowded"]?.state;
      const activeTab = await run.page.evaluate(() => {
        const tab = document.querySelector('[data-tab][aria-selected="true"]');
        const close = tab?.querySelector("[data-tab-close]");
        return tab === null || tab === undefined
          ? null
          : {
              narrow: tab.dataset.narrow === "true",
              closeShown:
                close !== null &&
                close !== undefined &&
                getComputedStyle(close).display !== "none" &&
                getComputedStyle(close).visibility !== "hidden",
              width: Math.round(tab.getBoundingClientRect().width),
            };
      });
      run.check(
        "crowded: the active tab keeps its close button however squeezed",
        activeTab !== null && !activeTab.narrow && activeTab.closeShown,
        { activeTab, overflows: crowded?.overflows },
      );
      const startId = watched(crowded ?? { tabs: [] }).start?.id;
      await run.page.hover(`[id="${startId}"]`);
      const hovered = await run.page.evaluate((id) => {
        const close = document.getElementById(id)?.querySelector("[data-tab-close]");
        return (
          close !== null &&
          close !== undefined &&
          getComputedStyle(close).display !== "none" &&
          getComputedStyle(close).visibility !== "hidden"
        );
      }, startId);
      run.check(
        "crowded: a narrow inactive tab shows its close button under the pointer",
        hovered,
        { startId },
      );
      await run.shot("crowded-hover");

      await closeExtraStartTabs(run.page);
      await step("uncrowded-again", "both show their close buttons again", showsButton);
      run.check(
        "uncrowded-again: the strip has room for every tab, so a dropped button is not crowding",
        results["uncrowded-again"]?.state.overflows === false,
        results["uncrowded-again"]?.state.overflows,
      );

      await openStartTabs(run.page, CROWDING_TABS);
      await resize(run.app, MIN_WINDOW);
      await step(
        "narrow-window",
        "both drop their close buttons at the minimum width",
        dropsButton,
      );

      await closeExtraStartTabs(run.page);
      await resize(run.app, DRIVER_WINDOW);
      await step("wide-window", "both show their close buttons once widened", showsButton);
    },
  },
};
