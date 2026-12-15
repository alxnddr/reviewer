import {
  chmodSync,
  copyFileSync,
  existsSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  CONVERSATION_KEY,
  DRAFT,
  PR,
  QUEUE_KEY,
  ROOT,
  conversationAnswer,
  git,
  answerDialogs,
  auditGhCalls,
  clickMenu,
  dialogsShown,
  emitReview,
  queueAnswer,
  queueNode,
  signedInTable,
  START_PAGE_MARK,
  until,
} from "./app-drive-lib.mjs";
import { closeTabFromMenu, gitEnvOf, queueFlow, queueSection } from "./app-drive-github.mjs";

// Main's background check of the review queue (`src/main/queue-watch/`), driven in the built app:
// turned on from the start page's Notify me and from Settings, its first check a silent baseline,
// a pull request that newly needs the reader told once (by the Dock on this build, by a banner when
// macOS shows one), the row marked New until the reader has looked, a click on the notification
// bringing the start page forward, sleep and the screen lock holding it, Off stopping it, and gh
// not connected pausing it. `app-drive.mjs`'s header has the rules every scenario keeps; these add
// the following.
//
//   queue-watch          Off by default: no check, Notify me in the heading, and a sleep and a
//                        wake ask nothing. Notify me: settings.json holds every 10 minutes, the
//                        one announcement is recorded and macOS's refusal (recorded `failed`)
//                        makes the Dock the delivery, the heading says so, and Settings' row
//                        shows the choice and the Dock's sentence. The first check tells nothing.
//                        A pull request newly asked of the reader: one bounce and the count, no
//                        second notification tried; the row marked New, the count cleared once
//                        the window has seen it. A check with nothing new tells nothing. One told
//                        while a review is in front stays unseen, the count with it, until the
//                        reader is back on the start page. Reset stops it: a wake armed before
//                        it asks nothing. Then a launch with the check already on, where the
//                        first told check tries a notification, which fails, and is told by the
//                        Dock in the same plan; the next is the Dock's alone.
//   queue-watch-sleep    The check held by a suspend and by a screen lock however long past the
//                        wake's due time, a resume under a lock arming nothing, and exactly one
//                        check ten seconds after both have cleared, not two; a quit with a wake
//                        pending is not held up.
//   queue-watch-banner   macOS showing (recorded `show`): turned on from Settings' row, which then
//                        says a notification; the words of a first request, a request again, new
//                        commits and two at once, each byte for byte from the stand-in's pull
//                        requests and silent; a pull request that fell off the page and came back
//                        not told again; the shown notification kept by main through a garbage
//                        collection; a click on it with a review in front and the window hidden
//                        showing the window on the start page with that row New and in view, the
//                        review still open; and, with main made to see the window focused, a told
//                        check said with no notification and no bounce.
//   queue-watch-paused   gh signed in nowhere: the row says the check is paused and links to
//                        Settings ▸ GitHub, the queue is never asked, nothing is told.
//   auto-review          Review automatically on, at most one a day, with a recorder as the
//                        reader's command (`agent-command/fixture.ts`'s machine). Launched on with
//                        nothing confirmed, a request runs nothing and the row asks to confirm, at
//                        800×500; turning it on shows main's dialog, whose Cancel leaves it off and
//                        whose confirm turns it on; raising the cap asks again. Two requests
//                        arrive in one check: the command runs once, for the first, with its
//                        values; the second is skipped, one at a time, and a later check starts
//                        nothing; the notification says Reviewing … automatically; the row reads
//                        Your agent is reviewing; Settings' row says 1 of 1 today, the last
//                        review and the skip, at 800×500, and off. After Stop and a relaunch, a
//                        third request is skipped for the day's cap and nothing runs.
//
// **Recorded, never shown.** Before a scenario turns the check on, main's `Notification.prototype`
// `show` and `close`, `Notification.remove`, and `app.dock`'s `setBadge` and `bounce` are replaced
// through `app.evaluate` with recorders (`installTellRecorders`), so no notification, badge or
// bounce reaches this Mac. The replaced `show` records the notification's words and answers it on
// the next tick the way the scenario says macOS does (`failed`, as for every build not signed by
// its developer, measured in `notif-proto`; or `show`), and holds the object only weakly, so
// whether main keeps it is main's to prove. The seam is checked before anything relies on it: a
// notification built in main after the patch resolves `show` to the recorder. A launch with the
// check already on starts its first check before the recorders are in, which is harmless: a first
// check is a baseline and only clears a count no one set.
//
// **No product constant is shortened.** A check after the first is reached by the real path:
// `powerMonitor`'s `suspend` and `resume` emitted in main, after which the check arms one wake
// `WAKE_DELAY_MS` (ten seconds) later, and the scenario waits for it. The stand-in's table decides
// what each check finds.
//
// **The screen is locked while this runs, and it is driven locked.** Main then has no focused
// window (`BrowserWindow.getFocusedWindow()` is null, recorded at each step), so its "nothing loud
// while Reviewer is in front" cannot be seen as in front, while the page's `document.hasFocus()`,
// which Playwright emulates, is true, so the window's "seen" runs for real. The one check that
// needs main to see a focused window replaces `getFocusedWindow` for that check alone and says so
// in its name. Real `lock-screen` and `unlock-screen` events may arrive meanwhile and hold the
// check; every power event main heard is recorded with whether the driver sent it.
//
// **An exposed run is not driven.** Exposure is read only on a packaged build
// (`github/exposure.ts`'s `exposingSwitches`), the driver runs `out/` unpackaged and never a
// packaged app, so a run here is never exposed; `watch.test.ts` and `queue-watch-row.test.ts` hold
// that case.

/** Where the queue's pull requests live: a repository no review of the shared fixtures is of. */
const API = { owner: "acme", repo: "api" };

/** The pull requests the scenarios queue, each with its own head. */
const PRS = {
  waiting: { number: 1, title: "Pin the client's TLS version" },
  asked: { number: 2, title: "Retry uploads with backoff" },
  fresh: { number: 3, title: "Stream large responses" },
  later: { number: 4, title: "Drop the legacy retry flag" },
  again: { number: 5, title: "Name the retry budget" },
  pushed: { number: 6, title: "Cap the upload size" },
  first: { number: 7, title: "Log the request id" },
  second: { number: 8, title: "Time out idle uploads" },
  focused: { number: 9, title: "Close the pool on shutdown" },
};

/** A commit of `pr`'s, `which` telling two apart. */
function headOf(pr, which = "a") {
  return `${which}${String(pr.number)}`.repeat(20);
}

/** `pr` as the queue's search answers it: asked of the reader (`requested`), or with their own
 * review (`mine`, `{ state, commit }`). */
function node(pr, { head = headOf(pr), requested = true, mine = null } = {}) {
  return queueNode({ ...API, number: pr.number, title: pr.title, head, requested, mine });
}

/** Approved at its head and asked of nobody: waiting on the author. */
function waitingNode(pr, head = headOf(pr)) {
  return node(pr, { head, requested: false, mine: { state: "APPROVED", commit: head } });
}

function table(nodes) {
  return signedInTable({ [QUEUE_KEY]: [queueAnswer(nodes)] });
}

/** How the notification names a pull request (`shared/queue-watch.ts`'s `headingName`). */
function named(pr) {
  return `${API.owner}/${API.repo} #${pr.number}`;
}

/** The words main says when the reader turns the check on (`queue-watch/tell.ts`). */
const ANNOUNCEMENT = {
  title: "Review requests",
  body: "Reviewer will tell you here when a pull request needs your review.",
};
const NOTIFICATION_ID = "review-requests";

/** Settings ▸ Pull requests' row, and the words under it (`lib/queue-watch-words.ts`). */
const WATCH_LABEL = "Check for new review requests";
const DOCK_SENTENCE =
  "When a pull request needs your review, Reviewer's Dock icon bounces once and the start page marks it New. macOS doesn't show notifications from this copy of Reviewer, because it isn't signed by its developer.";
const BANNER_SENTENCE =
  "When a pull request needs your review, macOS shows a notification, without a sound.";
const PAUSED_NO_GH =
  "Not checking, because gh isn't connected. Settings ▸ GitHub says how to connect it.";
const TURNED_ON_DOCK =
  "Reviewer now checks every 10 minutes. When a pull request needs your review, the Dock icon bounces and its row is marked New here.";

/** How long a wake's check is waited for: `WAKE_DELAY_MS` and the ask behind it. */
const WAKE_WAIT_MS = 40_000;
/** How long past a due time a scenario waits to say nothing ran. */
const PAST_DUE_MS = 20_000;
/** `watch.ts`'s `WAKE_DELAY_MS`, read off the source. */
const WAKE_DELAY_MS = Number(
  /export const WAKE_DELAY_MS = ([\d_]+);/u
    .exec(
      readFileSync(join(import.meta.dirname, "..", "src/main/queue-watch/watch.ts"), "utf8"),
    )?.[1]
    ?.replaceAll("_", ""),
);
/** How much later than `WAKE_DELAY_MS` a wake's ask may reach the stand-in: gh's start, and an
 * `auth status` before it once the sign-in is five minutes old. */
const WAKE_SLACK_MS = 6000;

/** The garbage collector main exposes for the kept-notification check. */
const EXPOSE_GC = "--js-flags=--expose-gc";

// --- the fixture -------------------------------------------------------------------------------

const WATCH_REVIEW_TITLE = "Tidy the fetch helper";

/** A reviews directory of its own holding one review of no pull request, to have a review in front
 * of the start page. */
function watchFixture(fixtures) {
  const built = fixtures.shared.get("watch");
  if (built !== undefined) {
    return built;
  }
  const rvwHome = join(fixtures.scratch, "watch-rvw-home");
  emitReview(
    fixtures.scratch,
    rvwHome,
    fixtures.repo,
    { ...DRAFT, overview: { ...DRAFT.overview, title: WATCH_REVIEW_TITLE } },
    [],
  );
  const made = { rvwHome };
  fixtures.shared.set("watch", made);
  return made;
}

// --- main's recorders ----------------------------------------------------------------------------

/** Replaces what main would show with recorders (the header says why and how), and listens to
 * `powerMonitor`. `answer` is what macOS is made to say to a notification: "failed" or "show".
 * Answers the seam check. */
function installTellRecorders(app, answer) {
  return app.evaluate(({ app: electronApp, Notification, powerMonitor }, macOS) => {
    const watch = {
      answer: macOS,
      notifications: [],
      objects: [],
      closed: [],
      removed: [],
      badges: [],
      bounces: [],
      power: [],
      sending: null,
    };
    globalThis.rig.watch = watch;
    const recordShow = function show() {
      watch.notifications.push({
        at: Date.now(),
        id: this.id,
        title: this.title,
        subtitle: this.subtitle,
        body: this.body,
        silent: this.silent,
        sound: this.sound,
        hasReply: this.hasReply,
        actions: this.actions?.length ?? 0,
      });
      // Weakly: whether the object lives is main's to keep, which a check below proves.
      watch.objects.push(new WeakRef(this));
      const said = watch.answer;
      setImmediate(() => {
        if (said === "failed") {
          this.emit("failed", {}, "Notifications are not allowed for this application");
        } else {
          this.emit("show", {});
        }
      });
    };
    Notification.prototype.show = recordShow;
    Notification.prototype.close = function close() {
      watch.closed.push({ at: Date.now(), title: this.title });
    };
    Notification.remove = (id) => {
      watch.removed.push({ at: Date.now(), id });
    };
    electronApp.dock.setBadge = (badge) => {
      watch.badges.push({ at: Date.now(), badge });
    };
    electronApp.dock.bounce = (type) => {
      watch.bounces.push({ at: Date.now(), type });
      return 0;
    };
    for (const name of ["suspend", "resume", "lock-screen", "unlock-screen"]) {
      powerMonitor.on(name, () => {
        watch.power.push({
          at: Date.now(),
          name,
          by: watch.sending === name ? "driver" : "system",
        });
      });
    }
    // The seam: a notification main builds after this resolves `show` to the recorder, through
    // the prototype, and the Dock's two calls are the recorders. Built, never shown.
    const probe = new Notification({ title: "probe", silent: true });
    return {
      showReachesInstances:
        probe.show === recordShow && !Object.hasOwn(probe, "show") && probe instanceof Notification,
      dockReplaced:
        electronApp.dock.setBadge.toString().includes("watch.badges") &&
        electronApp.dock.bounce.toString().includes("watch.bounces"),
      gcExposed: typeof globalThis.gc === "function",
    };
  }, answer);
}

/** Everything the recorders saw, the objects aside. */
function recordedTelling(app) {
  return app.evaluate(() => {
    const watch = globalThis.rig.watch;
    return {
      notifications: [...watch.notifications],
      closed: [...watch.closed],
      removed: [...watch.removed],
      badges: [...watch.badges],
      bounces: [...watch.bounces],
      power: [...watch.power],
    };
  });
}

/** Emits `name` on `powerMonitor` in main, marked as the driver's. Answers when. */
function emitPower(app, name) {
  return app.evaluate(({ powerMonitor }, event) => {
    const watch = globalThis.rig.watch;
    watch.sending = event;
    try {
      powerMonitor.emit(event);
    } finally {
      watch.sending = null;
    }
    return Date.now();
  }, name);
}

/** Whether main sees a focused window. */
function mainFocused(app) {
  return app.evaluate(({ BrowserWindow }) => BrowserWindow.getFocusedWindow() !== null);
}

function watchStatus(page) {
  return page.evaluate(() => window.reviewer.getQueueWatchStatus());
}

function settingsFile(run) {
  return JSON.parse(readFileSync(join(run.where.userData, "settings.json"), "utf8"));
}

/** How many times the stand-in was asked for the queue, by anyone. */
function queueSearches(standIn) {
  return auditGhCalls(standIn.calls()).filter(
    (entry) => entry.kind === "graphql" && entry.document === "REVIEW_QUEUE",
  ).length;
}

/** One check reached the real way: a suspend and a resume, the wake `WAKE_DELAY_MS` later, and
 * its answer stepped (main's `lastCheck` moves). What it took, under `label`. With `expect` false
 * (the check is off or paused) it waits once, twenty seconds past the wake's due time. */
async function wakeCheck(run, label, { expect = true } = {}) {
  const before = queueSearches(run.standIn);
  const lastBefore = (await watchStatus(run.page)).lastCheck;
  const focused = await mainFocused(run.app);
  await emitPower(run.app, "suspend");
  const resumedAt = await emitPower(run.app, "resume");
  const askedAt = await until(
    () => (queueSearches(run.standIn) > before ? Date.now() : null),
    expect ? WAKE_WAIT_MS : WAKE_DELAY_MS + PAST_DUE_MS,
  );
  const status = await until(
    async () => {
      const now = await watchStatus(run.page);
      return now.lastCheck === lastBefore ? null : now;
    },
    expect ? WAKE_WAIT_MS : 0,
  );
  const seen = {
    mainFocused: focused,
    searches: { before, after: queueSearches(run.standIn) },
    delayMs: askedAt === null ? null : askedAt - resumedAt,
    stepped: status !== null,
    status: status ?? (await watchStatus(run.page)),
    power: (await recordedTelling(run.app)).power.slice(-4),
  };
  run.observe(`wake:${label}`, seen);
  return seen;
}

/** The wake's ask came once, ten seconds after the resume, and its answer was stepped. */
function wakeRan(seen) {
  return (
    seen.stepped &&
    seen.searches.after === seen.searches.before + 1 &&
    seen.delayMs !== null &&
    seen.delayMs >= WAKE_DELAY_MS &&
    seen.delayMs < WAKE_DELAY_MS + WAKE_SLACK_MS
  );
}

// --- the window --------------------------------------------------------------------------------

/** The queue's rows: their text, whether each is marked New, and whether it is in the start page's
 * view. */
function queueRows(page) {
  return page.evaluate(() =>
    [...document.querySelectorAll('[id^="queue-row:"]')].map((row) => {
      const scroller = row.closest("[data-review-history]");
      const drawn = row.getBoundingClientRect();
      const shown = scroller?.getBoundingClientRect() ?? null;
      return {
        text: row.innerText.split("\n")[0] ?? "",
        marked: [...row.querySelectorAll("span")].some((span) => span.textContent === "New"),
        inView: shown === null ? null : drawn.top >= shown.top && drawn.bottom <= shown.bottom,
      };
    }),
  );
}

function rowOf(rows, pr) {
  return rows.find((row) => row.text.includes(pr.title)) ?? null;
}

/** The rows once `pr`'s is drawn marked New, or null. */
function markedRow(page, pr, timeoutMs = 20_000) {
  return until(async () => {
    const rows = await queueRows(page);
    return rowOf(rows, pr)?.marked === true ? rows : null;
  }, timeoutMs);
}

/** The tab strip: each tab's words and whether it is the one in front. */
function tabs(page) {
  return page.evaluate(() =>
    [...document.querySelectorAll('[role="tablist"][aria-label="Open reviews"] [role="tab"]')].map(
      (tab) => ({
        text: tab.innerText.trim(),
        selected: tab.getAttribute("aria-selected") === "true",
      }),
    ),
  );
}

/** Whether the start page is in front. */
async function startPageInFront(page) {
  return (
    (await page
      .getByText(START_PAGE_MARK)
      .first()
      .isVisible()
      .catch(() => false)) === true
  );
}

/** Opens the fixture's review from Other reviews, so a review is in front. */
async function openWatchReview(run) {
  const others = run.page.locator('section[aria-labelledby="other-reviews-heading"]');
  await others
    .getByRole("button", { name: new RegExp(WATCH_REVIEW_TITLE, "u") })
    .first()
    .click();
  return until(async () =>
    (await queueSection(run.page).count()) === 0 && !(await startPageInFront(run.page))
      ? true
      : null,
  );
}

/** Settings opened on Pull requests: the watch row's trigger. */
async function openWatchRow(run) {
  run.observe("settingsOpened", await clickMenu(run.app, ["Reviewer", "Settings…"]));
  await run.page.getByRole("tab", { name: "Pull requests" }).click();
  const trigger = run.page.getByRole("button", { name: WATCH_LABEL, exact: true });
  await trigger.waitFor();
  return trigger;
}

/** The watch row's words as drawn: its label, its sentence, its choice and its state lines. */
function watchRowText(page) {
  return page.evaluate((label) => {
    const trigger = [...document.querySelectorAll("button")].find(
      (button) => button.getAttribute("aria-label") === label,
    );
    let row = trigger?.parentElement ?? null;
    while (row !== null && !row.innerText.includes(label)) {
      row = row.parentElement;
    }
    return row?.innerText ?? null;
  }, WATCH_LABEL);
}

function watchRowSays(page, words, timeoutMs = 15_000) {
  return until(async () => {
    const text = await watchRowText(page);
    return text?.includes(words) === true ? text : null;
  }, timeoutMs);
}

/** Chooses `label` from the row's menu. */
async function chooseInterval(run, trigger, label) {
  await trigger.click();
  await run.page.getByRole("menuitemradio", { name: label, exact: true }).click();
}

async function closeSettings(page) {
  for (let press = 0; press < 3 && (await page.getByRole("dialog").count()) > 0; press += 1) {
    await page.keyboard.press("Escape");
    await page.waitForTimeout(300);
  }
}

// --- the scenarios -----------------------------------------------------------------------------

const BASELINE = [waitingNode(PRS.waiting), node(PRS.asked)];
const WITH_FRESH = [...BASELINE, node(PRS.fresh)];
const WITH_LATER = [...WITH_FRESH, node(PRS.later)];

/** What every watch scenario launches with. */
function watchScenario({ standIn, settings = () => ({}), run }) {
  return {
    standIn: () => standIn,
    settings,
    rvwHome: (fixtures) => watchFixture(fixtures).rvwHome,
    argv: () => [EXPOSE_GC],
    run,
  };
}

/** The told notifications since `from`. */
function since(list, from) {
  return list.slice(from);
}

export const WATCH_SCENARIOS = {
  "queue-watch": watchScenario({
    standIn: table(BASELINE),
    run: async (run) => {
      const { page } = run;
      const seam = await installTellRecorders(run.app, "failed");
      run.observe("seam", seam);
      run.check(
        "the recorders reach main: a Notification main builds resolves show to the recorder, and the Dock's two calls are replaced",
        seam.showReachesInstances && seam.dockReplaced,
        seam,
      );
      const queue = queueSection(page);
      await queue.getByRole("button", { name: "Review", exact: true }).waitFor();
      await until(() => (queueSearches(run.standIn) >= 1 ? true : null));

      // Off by default.
      const off = await watchStatus(page);
      const heading = await queue.innerText();
      run.observe("offStatus", off);
      run.check(
        "off by default: main's status is off with no check made, and settings.json holds no queueWatch",
        off.every === "off" &&
          off.lastCheck === null &&
          !Object.hasOwn(settingsFile(run), "queueWatch"),
        { status: off, file: settingsFile(run).queueWatch ?? null },
      );
      run.check(
        "off by default: the queue's heading offers Notify me",
        (await queue.getByRole("button", { name: "Notify me", exact: true }).count()) === 1,
        heading.split("\n").slice(0, 3),
      );
      await run.shot("heading-notify-me");
      const offWake = await wakeCheck(run, "while off", { expect: false });
      const offTold = await recordedTelling(run.app);
      run.check(
        "off: a sleep and a wake ask the stand-in nothing beyond the start page's own one ask, and nothing is told",
        offWake.searches.before === 1 &&
          offWake.searches.after === 1 &&
          !offWake.stepped &&
          offTold.notifications.length === 0 &&
          offTold.badges.length === 0 &&
          offTold.bounces.length === 0,
        { searches: offWake.searches, told: offTold },
      );

      // Notify me.
      await queue.getByRole("button", { name: "Notify me", exact: true }).click();
      const chosen = await until(() => settingsFile(run).queueWatch ?? null);
      const announced = await until(async () => {
        const seen = await recordedTelling(run.app);
        return seen.notifications.length > 0 ? seen.notifications : null;
      });
      run.observe("announcement", announced);
      run.check("Notify me writes every 10 minutes to settings.json", chosen === "10m", chosen);
      run.check(
        "Notify me announces once, silently, in the announcement's words and the one id",
        announced?.length === 1 &&
          announced[0].title === ANNOUNCEMENT.title &&
          announced[0].body === ANNOUNCEMENT.body &&
          announced[0].silent === true &&
          announced[0].id === NOTIFICATION_ID,
        announced,
      );
      const dock = await until(async () => {
        const status = await watchStatus(page);
        return status.delivery.kind === "dock" && status.lastCheck !== null ? status : null;
      });
      run.observe("statusAfterNotifyMe", dock);
      run.check(
        "macOS's refusal of the announcement makes the Dock the delivery, and the first check is made",
        dock !== null && dock.every === "10m" && dock.paused === null,
        dock ?? (await watchStatus(page)),
      );
      const line = await until(async () => {
        const text = await queue.innerText();
        return text.includes(TURNED_ON_DOCK) ? text : null;
      });
      run.check(
        "under the heading: what now happens, the Dock's way, and Notify me is gone",
        line !== null &&
          (await queue.getByRole("button", { name: "Notify me", exact: true }).count()) === 0,
        (line ?? (await queue.innerText())).split("\n").slice(0, 4),
      );
      await run.shot("heading-turned-on");
      const baseline = await recordedTelling(run.app);
      const baselineRows = await queueRows(page);
      run.observe("afterBaseline", { told: baseline, rows: baselineRows });
      run.check(
        "the first check is a baseline: no notification but the announcement, no bounce, no count, no row marked New",
        baseline.notifications.length === 1 &&
          baseline.bounces.length === 0 &&
          baseline.badges.every((entry) => entry.badge === "") &&
          baselineRows.length === 2 &&
          baselineRows.every((row) => !row.marked),
        { badges: baseline.badges, bounces: baseline.bounces, rows: baselineRows },
      );

      const trigger = await openWatchRow(run);
      const rowOn = await watchRowSays(page, DOCK_SENTENCE);
      run.observe("settingsRowOn", rowOn);
      run.check(
        "Settings' row shows every 10 minutes, the Dock's sentence, and when it last checked",
        (await trigger.innerText()).includes("Every 10 minutes") &&
          rowOn?.includes("Last checked just now.") === true,
        { choice: await trigger.innerText(), row: rowOn },
      );
      await run.shot("settings-on-dock");
      await closeSettings(page);

      // A pull request newly asked of the reader.
      run.standIn.setTable(table(WITH_FRESH));
      const toldWake = await wakeCheck(run, "a new request");
      run.check(
        "the wake's check asks once, ten seconds after the resume",
        wakeRan(toldWake),
        toldWake,
      );
      const toldSeen = await until(async () => {
        const seen = await recordedTelling(run.app);
        return seen.bounces.length > 0 && seen.badges.some((entry) => entry.badge === "1")
          ? seen
          : null;
      });
      run.check(
        "main sees no focused window while the screen is locked (so the check is told loudly)",
        toldWake.mainFocused === false,
        toldWake.mainFocused,
      );
      run.check(
        "told by the Dock: one informational bounce and the count 1, and no second notification tried",
        toldSeen !== null &&
          toldSeen.bounces.length === 1 &&
          toldSeen.bounces[0].type === "informational" &&
          toldSeen.notifications.length === 1,
        toldSeen ?? (await recordedTelling(run.app)),
      );
      const marked = await markedRow(page, PRS.fresh);
      run.observe("rowsMarked", marked);
      run.check(
        "the window marks the new pull request's row New, and no other",
        marked !== null &&
          marked.filter((row) => row.marked).length === 1 &&
          rowOf(marked, PRS.fresh)?.marked === true,
        marked ?? (await queueRows(page)),
      );
      await run.shot("marked-new");
      const cleared = await until(async () => {
        const status = await watchStatus(page);
        const seen = await recordedTelling(run.app);
        return status.unseen.length === 0 && seen.badges.at(-1)?.badge === ""
          ? { status, seen }
          : null;
      });
      run.check(
        "once the window has seen it: main's unseen list is empty, the count cleared, the delivered notification removed by its id",
        cleared !== null && cleared.seen.removed.some((entry) => entry.id === NOTIFICATION_ID),
        cleared ?? { status: await watchStatus(page), told: await recordedTelling(run.app) },
      );

      // Nothing new.
      const quietFrom = await recordedTelling(run.app);
      const quietWake = await wakeCheck(run, "nothing new");
      await page.waitForTimeout(2000);
      const quiet = await recordedTelling(run.app);
      run.check(
        "a check with nothing new, the told pull request still asked of the reader, tells nothing again",
        wakeRan(quietWake) &&
          quiet.bounces.length === quietFrom.bounces.length &&
          quiet.notifications.length === quietFrom.notifications.length &&
          since(quiet.badges, quietFrom.badges.length).every((entry) => entry.badge === ""),
        { wake: quietWake.searches, told: quiet },
      );

      // Told while a review is in front.
      const opened = await openWatchReview(run);
      run.check("the fixture's review opens in front of the start page", opened === true, opened);
      run.standIn.setTable(table(WITH_LATER));
      const reviewWake = await wakeCheck(run, "a review in front");
      await page.waitForTimeout(3000);
      const behind = await recordedTelling(run.app);
      const behindStatus = await watchStatus(page);
      run.observe("toldBehindReview", { told: behind, status: behindStatus });
      run.check(
        "told while a review is in front: main keeps it unseen and the count stays 1",
        wakeRan(reviewWake) &&
          behindStatus.unseen.length === 1 &&
          behindStatus.unseen[0].number === PRS.later.number &&
          behind.badges.at(-1)?.badge === "1" &&
          behind.bounces.length === 2,
        {
          unseen: behindStatus.unseen,
          lastBadge: behind.badges.at(-1),
          bounces: behind.bounces.length,
        },
      );
      await closeTabFromMenu(run, "closeTabFocus");
      const back = await markedRow(page, PRS.later);
      const backStatus = await until(async () => {
        const status = await watchStatus(page);
        return status.unseen.length === 0 ? status : null;
      });
      const backTold = await recordedTelling(run.app);
      run.check(
        "back on the start page: that row is marked New, main's unseen list empties and the count clears",
        back !== null &&
          rowOf(back, PRS.later)?.marked === true &&
          backStatus !== null &&
          backTold.badges.at(-1)?.badge === "",
        { rows: back, unseen: backStatus?.unseen ?? null, lastBadge: backTold.badges.at(-1) },
      );
      await run.shot("marked-after-review");

      // Reset, with a wake already armed.
      const offFrom = queueSearches(run.standIn);
      await emitPower(run.app, "suspend");
      await emitPower(run.app, "resume");
      const offTrigger = await openWatchRow(run);
      await page
        .getByRole("button", { name: `Reset ${WATCH_LABEL} to its default`, exact: true })
        .click();
      const reset = await until(async () => {
        const status = await watchStatus(page);
        return status.every === "off" ? status : null;
      });
      const resetAt = Date.now();
      await page.waitForTimeout(PAST_DUE_MS);
      const afterReset = await recordedTelling(run.app);
      run.observe("afterReset", {
        status: await watchStatus(page),
        file: settingsFile(run).queueWatch ?? null,
        searches: [offFrom, queueSearches(run.standIn)],
        waitedMs: Date.now() - resetAt,
      });
      run.check(
        "Reset: settings.json holds no queueWatch, main says off, the count is cleared, and the wake armed before it asks nothing",
        reset !== null &&
          !Object.hasOwn(settingsFile(run), "queueWatch") &&
          afterReset.badges.at(-1)?.badge === "" &&
          queueSearches(run.standIn) === offFrom &&
          (await offTrigger.innerText()).includes("Off"),
        { searches: [offFrom, queueSearches(run.standIn)], choice: await offTrigger.innerText() },
      );
      await run.shot("settings-off");
      await closeSettings(page);
      run.check(
        "off again, the heading offers Notify me",
        (await queue.getByRole("button", { name: "Notify me", exact: true }).count()) === 1,
        null,
      );

      // A launch with the check already on: its first told check tries a notification.
      run.standIn.setTable(table(BASELINE));
      await run.relaunch({ argv: [EXPOSE_GC], settings: { queueWatch: "5m" } });
      const seamAgain = await installTellRecorders(run.app, "failed");
      run.observe("seamAfterRelaunch", seamAgain);
      const started = await until(async () => {
        const status = await watchStatus(run.page);
        return status.lastCheck === null ? null : status;
      }, 30_000);
      run.check(
        "launched with the check on: the first check runs at once, with nothing tried yet",
        started !== null && started.every === "5m" && started.delivery.kind === "untried",
        started,
      );
      run.standIn.setTable(table(WITH_FRESH));
      const triedWake = await wakeCheck(run, "first told after a launch");
      const tried = await until(async () => {
        const seen = await recordedTelling(run.app);
        return seen.notifications.length > 0 && seen.bounces.length > 0 ? seen : null;
      });
      run.observe("triedAfterLaunch", tried);
      run.check(
        "the first told check of a launch tries one notification, silent, in notificationText's words for a first request",
        wakeRan(triedWake) &&
          tried?.notifications.length === 1 &&
          tried.notifications[0].title === "Review requested" &&
          tried.notifications[0].body === `${named(PRS.fresh)}: ${PRS.fresh.title}` &&
          tried.notifications[0].silent === true,
        tried?.notifications ?? null,
      );
      run.check(
        "macOS refuses it, and the same check is told by the Dock: one bounce and the count; the delivery is the Dock",
        tried?.bounces.length === 1 &&
          tried.badges.some((entry) => entry.badge === "1") &&
          (await watchStatus(run.page)).delivery.kind === "dock",
        { bounces: tried?.bounces ?? null, badges: tried?.badges ?? null },
      );
      run.standIn.setTable(table(WITH_LATER));
      const dockWake = await wakeCheck(run, "told after the refusal");
      const dockOnly = await until(async () => {
        const seen = await recordedTelling(run.app);
        return seen.bounces.length > 1 ? seen : null;
      });
      run.check(
        "the next told check of that launch is the Dock's alone: a bounce and no notification tried",
        wakeRan(dockWake) && dockOnly !== null && dockOnly.notifications.length === 1,
        dockOnly ?? (await recordedTelling(run.app)),
      );
      run.observe("telling", await recordedTelling(run.app));
    },
  }),

  "queue-watch-sleep": watchScenario({
    standIn: table(BASELINE),
    settings: () => ({ queueWatch: "5m" }),
    run: async (run) => {
      const { page } = run;
      run.observe("seam", await installTellRecorders(run.app, "failed"));
      const started = await until(async () => {
        const status = await watchStatus(page);
        return status.lastCheck === null ? null : status;
      }, 30_000);
      run.check("the check is on and its first check made", started !== null, started);
      run.observe("mainFocusedAtStart", await mainFocused(run.app));

      // A wake armed, then a suspend before it is due.
      let from = queueSearches(run.standIn);
      await emitPower(run.app, "suspend");
      await emitPower(run.app, "resume");
      await page.waitForTimeout(3000);
      await emitPower(run.app, "suspend");
      await page.waitForTimeout(WAKE_DELAY_MS + PAST_DUE_MS);
      run.check(
        "asleep: a wake armed before the suspend asks nothing, waited twenty seconds past its due time",
        queueSearches(run.standIn) === from,
        { before: from, after: queueSearches(run.standIn) },
      );

      // A wake armed, then the screen locked before it is due.
      await emitPower(run.app, "resume");
      await page.waitForTimeout(3000);
      await emitPower(run.app, "lock-screen");
      await page.waitForTimeout(WAKE_DELAY_MS + PAST_DUE_MS);
      run.check(
        "locked: a wake armed before the lock asks nothing, waited twenty seconds past its due time",
        queueSearches(run.standIn) === from,
        { before: from, after: queueSearches(run.standIn) },
      );

      // Asleep and locked; a resume while still locked arms nothing.
      await emitPower(run.app, "suspend");
      await emitPower(run.app, "resume");
      await page.waitForTimeout(WAKE_DELAY_MS + PAST_DUE_MS / 2);
      run.check(
        "a resume while the screen is still locked asks nothing",
        queueSearches(run.standIn) === from,
        { before: from, after: queueSearches(run.standIn) },
      );
      const unlockedAt = await emitPower(run.app, "unlock-screen");
      const askedAt = await until(
        () => (queueSearches(run.standIn) > from ? Date.now() : null),
        WAKE_WAIT_MS,
      );
      await page.waitForTimeout(PAST_DUE_MS);
      const one = {
        delayMs: askedAt === null ? null : askedAt - unlockedAt,
        after: queueSearches(run.standIn),
      };
      run.observe("afterUnlock", one);
      run.check(
        "once both have cleared, exactly one check runs, ten seconds after, and not a second",
        one.after === from + 1 &&
          one.delayMs !== null &&
          one.delayMs >= WAKE_DELAY_MS &&
          one.delayMs < WAKE_DELAY_MS + WAKE_SLACK_MS,
        one,
      );

      // A resume and an unlock a second apart: one check.
      from = queueSearches(run.standIn);
      await emitPower(run.app, "suspend");
      await emitPower(run.app, "lock-screen");
      await emitPower(run.app, "resume");
      await page.waitForTimeout(1000);
      const unlockedAgain = await emitPower(run.app, "unlock-screen");
      const askedAgain = await until(
        () => (queueSearches(run.standIn) > from ? Date.now() : null),
        WAKE_WAIT_MS,
      );
      await page.waitForTimeout(PAST_DUE_MS);
      const pair = {
        delayMs: askedAgain === null ? null : askedAgain - unlockedAgain,
        after: queueSearches(run.standIn),
      };
      run.observe("resumeThenUnlock", pair);
      run.check(
        "a resume and an unlock a second apart are one check, ten seconds after the unlock",
        pair.after === from + 1 &&
          pair.delayMs !== null &&
          pair.delayMs >= WAKE_DELAY_MS &&
          pair.delayMs < WAKE_DELAY_MS + WAKE_SLACK_MS,
        pair,
      );
      const power = (await recordedTelling(run.app)).power;
      run.observe("power", power);
      run.check(
        "every power event main heard was the driver's (a lock or unlock from the system would explain a difference above)",
        power.every((event) => event.by === "driver"),
        power.filter((event) => event.by !== "driver"),
      );

      // A quit with a wake pending.
      await emitPower(run.app, "suspend");
      await emitPower(run.app, "resume");
      const quitFrom = Date.now();
      const exitedAt = await run.quit();
      run.check(
        "a quit with a wake pending is not held up by it: the app is gone within five seconds",
        exitedAt !== null && exitedAt - quitFrom < 5000,
        { tookMs: exitedAt === null ? null : exitedAt - quitFrom },
      );
    },
  }),

  "queue-watch-banner": watchScenario({
    standIn: table([
      waitingNode(PRS.waiting),
      node(PRS.asked),
      node(PRS.again, {
        requested: false,
        mine: { state: "COMMENTED", commit: headOf(PRS.again) },
      }),
      node(PRS.pushed, {
        requested: false,
        mine: { state: "COMMENTED", commit: headOf(PRS.pushed) },
      }),
    ]),
    run: async (run) => {
      const { page } = run;
      const seam = await installTellRecorders(run.app, "show");
      run.observe("seam", seam);
      run.check(
        "the recorders reach main, and main's garbage collector is exposed for the kept-notification check",
        seam.showReachesInstances && seam.dockReplaced && seam.gcExposed,
        seam,
      );
      const queue = queueSection(page);
      await queue.getByRole("button", { name: "Review", exact: true }).waitFor();

      // On from Settings' row.
      const trigger = await openWatchRow(run);
      const rowOff = await watchRowText(page);
      run.observe("settingsRowOff", rowOff);
      await chooseInterval(run, trigger, "Every 5 minutes");
      const chosen = await until(() => settingsFile(run).queueWatch ?? null);
      const rowBanner = await watchRowSays(page, BANNER_SENTENCE);
      const announced = (await recordedTelling(run.app)).notifications;
      run.check(
        "Settings' row turns it on: settings.json holds every 5 minutes, the announcement is recorded",
        chosen === "5m" &&
          announced.length === 1 &&
          announced[0].title === ANNOUNCEMENT.title &&
          announced[0].body === ANNOUNCEMENT.body,
        { chosen, announced },
      );
      run.check(
        "macOS showed it: the delivery is the banner, and the row says a notification",
        rowBanner !== null && (await watchStatus(page)).delivery.kind === "banner",
        rowBanner ?? (await watchRowText(page)),
      );
      // The interval's menu stays open after a choice (a radio item does not close it).
      await page.keyboard.press("Escape");
      await until(async () => ((await watchStatus(page)).lastCheck === null ? null : true));
      const heard = await watchRowSays(page, "Last checked just now.");
      run.observe("settingsRowAfterFirstCheck", heard ?? (await watchRowText(page)));
      run.check(
        "once the first check is made, the open row says it last checked just now, without being opened again",
        heard !== null,
        heard ?? (await watchRowText(page)),
      );
      await run.shot("settings-banner");
      await closeSettings(page);

      // A first request, told while a review is in front and the window hidden.
      run.check("the fixture's review opens in front", (await openWatchReview(run)) === true, null);
      const tabsBefore = await tabs(page);
      await run.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.hide());
      run.standIn.setTable(
        table([
          waitingNode(PRS.waiting),
          node(PRS.asked),
          node(PRS.again, {
            requested: false,
            mine: { state: "COMMENTED", commit: headOf(PRS.again) },
          }),
          node(PRS.pushed, {
            requested: false,
            mine: { state: "COMMENTED", commit: headOf(PRS.pushed) },
          }),
          node(PRS.fresh),
        ]),
      );
      const freshWake = await wakeCheck(run, "a first request");
      const fresh = await until(async () => {
        const seen = await recordedTelling(run.app);
        return seen.notifications.length > 1 ? seen : null;
      });
      const shown = fresh?.notifications.at(-1) ?? null;
      run.observe("notificationFirstRequest", shown);
      run.check(
        "a first request: one notification, silent, the one id, title Review requested and body the pull request's name and title byte for byte, nothing else on it",
        wakeRan(freshWake) &&
          fresh?.notifications.length === 2 &&
          shown.id === NOTIFICATION_ID &&
          shown.title === "Review requested" &&
          shown.body === `${named(PRS.fresh)}: ${PRS.fresh.title}` &&
          shown.silent === true &&
          (shown.subtitle ?? "") === "" &&
          shown.hasReply === false &&
          shown.actions === 0,
        shown,
      );
      run.check(
        "with the banner, no bounce; the count is 1 and main keeps it unseen behind the review",
        fresh?.bounces.length === 0 &&
          fresh.badges.at(-1)?.badge === "1" &&
          (await watchStatus(page)).unseen.length === 1,
        { bounces: fresh?.bounces ?? null, lastBadge: fresh?.badges.at(-1) ?? null },
      );

      // Main keeps the object it showed: a garbage collection leaves it to be clicked.
      await run.app.evaluate(() => globalThis.gc());
      await page.waitForTimeout(500);
      await run.app.evaluate(() => globalThis.gc());
      const kept = await run.app.evaluate(
        () => globalThis.rig.watch.objects.at(-1)?.deref() !== undefined,
      );
      run.check(
        "main keeps the notification it showed through a garbage collection (Electron takes a collected one out of Notification Center, and its click goes nowhere)",
        kept === true,
        kept,
      );
      const clicked = await run.app.evaluate(() => {
        const notification = globalThis.rig.watch.objects.at(-1)?.deref();
        if (notification === undefined) {
          return "collected";
        }
        notification.emit("click", {});
        return "clicked";
      });
      run.observe("click", clicked);
      const visible = await until(() =>
        run.app.evaluate(
          ({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.isVisible() ?? false,
        ),
      );
      const landed = await markedRow(page, PRS.fresh);
      const tabsAfter = await tabs(page);
      run.observe("afterClick", { visible, rows: landed, tabsBefore, tabsAfter });
      run.check(
        "a click on it shows the window with the start page in front, the review still open in its tab",
        clicked === "clicked" &&
          visible === true &&
          (await startPageInFront(page)) &&
          tabsAfter.some((tab) => tab.text.includes(WATCH_REVIEW_TITLE)) &&
          tabsAfter.length >= tabsBefore.length,
        { clicked, visible, tabsBefore, tabsAfter },
      );
      run.check(
        "and that pull request's row is marked New and in view",
        landed !== null &&
          rowOf(landed, PRS.fresh)?.marked === true &&
          rowOf(landed, PRS.fresh)?.inView === true,
        landed,
      );
      await run.shot("after-click");

      // Requested again at a commit the reader reviewed; #2 drops off the page meanwhile.
      const againFrom = (await recordedTelling(run.app)).notifications.length;
      run.standIn.setTable(
        table([
          waitingNode(PRS.waiting),
          node(PRS.again, {
            requested: true,
            mine: { state: "COMMENTED", commit: headOf(PRS.again) },
          }),
          node(PRS.pushed, {
            requested: false,
            mine: { state: "COMMENTED", commit: headOf(PRS.pushed) },
          }),
          node(PRS.fresh),
        ]),
      );
      const againWake = await wakeCheck(run, "requested again");
      const again = await until(async () => {
        const seen = await recordedTelling(run.app);
        return seen.notifications.length > againFrom ? since(seen.notifications, againFrom) : null;
      });
      run.observe("notificationRequestedAgain", again);
      run.check(
        "asked again at the commit the reader reviewed: Review requested again, with its name and title",
        wakeRan(againWake) &&
          again?.length === 1 &&
          again[0].title === "Review requested again" &&
          again[0].body === `${named(PRS.again)}: ${PRS.again.title}`,
        again,
      );

      // New commits after the reader's review; #2 back on the page, asked for the same reason.
      const pushedFrom = (await recordedTelling(run.app)).notifications.length;
      run.standIn.setTable(
        table([
          waitingNode(PRS.waiting),
          node(PRS.asked),
          node(PRS.again, {
            requested: true,
            mine: { state: "COMMENTED", commit: headOf(PRS.again) },
          }),
          node(PRS.pushed, {
            head: headOf(PRS.pushed, "b"),
            requested: false,
            mine: { state: "COMMENTED", commit: headOf(PRS.pushed) },
          }),
          node(PRS.fresh),
        ]),
      );
      const pushedWake = await wakeCheck(run, "new commits");
      const pushed = await until(async () => {
        const seen = await recordedTelling(run.app);
        return seen.notifications.length > pushedFrom
          ? since(seen.notifications, pushedFrom)
          : null;
      });
      await page.waitForTimeout(2000);
      const pushedAll = since((await recordedTelling(run.app)).notifications, pushedFrom);
      run.observe("notificationNewCommits", pushedAll);
      run.check(
        "new commits since the reader's review: New commits to review, with its name and title",
        wakeRan(pushedWake) &&
          pushed !== null &&
          pushedAll.length === 1 &&
          pushedAll[0].title === "New commits to review" &&
          pushedAll[0].body === `${named(PRS.pushed)}: ${PRS.pushed.title}`,
        pushedAll,
      );
      run.check(
        "a pull request that fell off the page and came back asked for the same reason is not told again",
        pushedAll.every((entry) => !entry.body.includes(named(PRS.asked))),
        pushedAll,
      );

      // Two at once.
      const twoFrom = (await recordedTelling(run.app)).notifications.length;
      const withTwo = [
        waitingNode(PRS.waiting),
        node(PRS.asked),
        node(PRS.again, {
          requested: true,
          mine: { state: "COMMENTED", commit: headOf(PRS.again) },
        }),
        node(PRS.pushed, {
          head: headOf(PRS.pushed, "b"),
          requested: false,
          mine: { state: "COMMENTED", commit: headOf(PRS.pushed) },
        }),
        node(PRS.fresh),
        node(PRS.first),
        node(PRS.second),
      ];
      run.standIn.setTable(table(withTwo));
      const twoWake = await wakeCheck(run, "two at once");
      const two = await until(async () => {
        const seen = await recordedTelling(run.app);
        return seen.notifications.length > twoFrom ? since(seen.notifications, twoFrom) : null;
      });
      run.observe("notificationTwo", two);
      run.check(
        "two at once: one notification, 2 pull requests need your review, one line each",
        wakeRan(twoWake) &&
          two?.length === 1 &&
          two[0].title === "2 pull requests need your review" &&
          two[0].body ===
            `${named(PRS.first)}: ${PRS.first.title}\n${named(PRS.second)}: ${PRS.second.title}`,
        two,
      );

      // Main made to see the window focused, for this one check: nothing loud.
      const focusFrom = await recordedTelling(run.app);
      await run.app.evaluate(({ BrowserWindow }) => {
        const window = BrowserWindow.getAllWindows()[0];
        globalThis.rig.watch.getFocusedWindow = BrowserWindow.getFocusedWindow;
        BrowserWindow.getFocusedWindow = () => window ?? null;
      });
      run.standIn.setTable(table([...withTwo, node(PRS.focused)]));
      const focusedWake = await wakeCheck(run, "main sees a focused window (stubbed)");
      await page.waitForTimeout(3000);
      await run.app.evaluate(({ BrowserWindow }) => {
        BrowserWindow.getFocusedWindow = globalThis.rig.watch.getFocusedWindow;
      });
      const focusedTold = await recordedTelling(run.app);
      run.observe("toldWhileFocusedStub", focusedTold);
      run.check(
        "with BrowserWindow.getFocusedWindow stubbed to answer the window (the locked screen focuses none): a told check shows no notification and no bounce, and only sets the count",
        focusedWake.mainFocused === true &&
          wakeRan(focusedWake) &&
          focusedTold.notifications.length === focusFrom.notifications.length &&
          focusedTold.bounces.length === focusFrom.bounces.length &&
          since(focusedTold.badges, focusFrom.badges.length).some((entry) => entry.badge === "1"),
        {
          notifications: focusedTold.notifications.length,
          badges: since(focusedTold.badges, focusFrom.badges.length),
        },
      );
      const focusedMarked = await markedRow(page, PRS.focused);
      run.check(
        "and the start page in front marks its row New",
        focusedMarked !== null,
        focusedMarked ?? (await queueRows(page)),
      );
      await run.shot("marked-while-focused");
      run.observe("telling", await recordedTelling(run.app));
    },
  }),

  "queue-watch-paused": watchScenario({
    standIn: { ...table(BASELINE), auth: { hosts: {} } },
    settings: () => ({ queueWatch: "10m" }),
    run: async (run) => {
      const { page } = run;
      run.observe("seam", await installTellRecorders(run.app, "failed"));
      const paused = await until(async () => {
        const status = await watchStatus(page);
        return status.paused === "noGh" ? status : null;
      }, 30_000);
      run.observe("status", paused ?? (await watchStatus(page)));
      run.check(
        "gh signed in nowhere: main says the check is paused for gh",
        paused !== null && paused.every === "10m",
        paused ?? (await watchStatus(page)),
      );
      await openWatchRow(run);
      const row = await watchRowSays(page, PAUSED_NO_GH);
      run.observe("settingsRowPaused", row);
      const link = page
        .getByRole("dialog")
        .getByRole("button", { name: "Settings ▸ GitHub", exact: true });
      run.check(
        "the row says it is not checking because gh isn't connected, with Settings ▸ GitHub as its link",
        row !== null && (await link.count()) === 1,
        row ?? (await watchRowText(page)),
      );
      await run.shot("settings-paused-no-gh");
      await link.click();
      const githubTab = await until(async () =>
        (await page.getByRole("tab", { name: "GitHub", selected: true }).count()) === 1
          ? true
          : null,
      );
      run.check("the link opens Settings on the GitHub tab", githubTab === true, githubTab);
      await closeSettings(page);
      const wake = await wakeCheck(run, "paused", { expect: false });
      const told = await recordedTelling(run.app);
      run.check(
        "paused: neither the launch nor a wake asks the queue, and nothing is told",
        queueSearches(run.standIn) === 0 &&
          wake.searches.after === 0 &&
          told.notifications.length === 0 &&
          told.bounces.length === 0,
        { searches: queueSearches(run.standIn), told },
      );
      run.check(
        "with gh signed in nowhere the start page draws no queue",
        (await queueSection(page).count()) === 0,
        null,
      );
    },
  }),
};

// --- Review automatically ------------------------------------------------------------------------

const FIXTURE = join(ROOT, "src", "main", "agent-command", "fixture.ts");
/** A recorder that then stays running, so its run is out until Stop. */
const AUTO_PROGRAM = "review-holds";
const AUTO_LINE = `${AUTO_PROGRAM} {pr} {kind} {base} {title}`;
const AUTO_LABEL = "Review automatically";
const AUTO_PRS = {
  early: { number: 45, title: "Bump the parser" },
  first: { number: PR.number, title: "Retry uploads with backoff" },
  second: { number: 43, title: "Stream large responses" },
  third: { number: 44, title: "Log the request id" },
};

/** `pr` asked of the reader, in the pull request flow's repository, 40 lines changed. */
function autoNode(flow, pr) {
  return {
    ...queueNode({ number: pr.number, title: pr.title, head: flow.prHead }),
    additions: 30,
    deletions: 10,
  };
}

function autoTable(flow, prs) {
  return signedInTable({
    [QUEUE_KEY]: [queueAnswer(prs.map((pr) => autoNode(flow, pr)))],
    [CONVERSATION_KEY]: [conversationAnswer({ head: flow.prHead })],
  });
}

function autoRecordings(appHome) {
  const dir = join(appHome, "recorded");
  return existsSync(dir)
    ? readdirSync(dir)
        .toSorted()
        .map((name) => JSON.parse(readFileSync(join(dir, name), "utf8")))
    : [];
}

function autoStatus(page) {
  return page.evaluate(() => window.reviewer.getAutoReviewStatus());
}

/** Review automatically's row text in Settings, once it holds `words`, or null. */
function autoRowSays(run, words) {
  return until(async () => {
    const text = await run.page.evaluate(
      () => document.querySelector("[data-auto-review-row]")?.innerText ?? null,
    );
    return text !== null && text.includes(words) ? text : null;
  }, 15_000);
}

const autoScenario = {
  setup: async (fixtures, appHome) => {
    const flow = queueFlow(fixtures, "auto-review");
    for (const pr of [AUTO_PRS.second, AUTO_PRS.third]) {
      git(flow.hub, "update-ref", `refs/pull/${pr.number}/head`, flow.prHead);
    }
    const { createCommandRig } = await import(FIXTURE);
    const rig = createCommandRig();
    for (const name of [".zshenv", ".zprofile", ".zshrc", ".bash_profile", ".profile"]) {
      copyFileSync(join(rig.home, name), join(appHome, name));
    }
    const holds = join(rig.bin, AUTO_PROGRAM);
    writeFileSync(holds, '#!/bin/sh\nreview-recorder "$@"\nexec sleep 600\n');
    chmodSync(holds, 0o755);
    fixtures.shared.set("rig:auto-review", rig);
  },
  teardown: (fixtures) => {
    fixtures.shared.get("rig:auto-review")?.dispose();
    fixtures.shared.delete("rig:auto-review");
  },
  standIn: (fixtures) => autoTable(queueFlow(fixtures, "auto-review"), []),
  userData: (fixtures) => queueFlow(fixtures, "auto-review").userData,
  rvwHome: (fixtures) => queueFlow(fixtures, "auto-review").rvwHome,
  env: (fixtures) => gitEnvOf(queueFlow(fixtures, "auto-review")),
  settings: () => ({
    agentCommand: AUTO_LINE,
    queueWatch: "10m",
    autoReview: { on: true, perDay: 1 },
  }),
  argv: () => [EXPOSE_GC],
  run: async (run) => {
    const flow = queueFlow(run.fixtures, "auto-review");
    const seam = await installTellRecorders(run.app, "show");
    run.check("the recorders reach main", seam.showReachesInstances && seam.dockReplaced, seam);
    const baseline = await until(async () => {
      const status = await watchStatus(run.page);
      return status.lastCheck === null ? null : status;
    }, 30_000);
    run.check("launched on, the first check runs and is the baseline", baseline !== null, baseline);

    // On in settings.json, but never confirmed in main's dialog: a request runs nothing.
    run.standIn.setTable(autoTable(flow, [AUTO_PRS.early]));
    const unconfirmed = await wakeCheck(run, "unconfirmed request");
    await run.page.waitForTimeout(3000);
    const before = await autoStatus(run.page);
    run.check(
      "with nothing confirmed, a new request runs nothing and main holds no consent",
      wakeRan(unconfirmed) &&
        autoRecordings(run.appHome).length === 0 &&
        before.consent === null &&
        before.today === 0,
      { status: before, recordings: autoRecordings(run.appHome).length },
    );
    await run.app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.setSize(800, 500);
    });
    await clickMenu(run.app, ["Reviewer", "Settings…"]);
    await run.page.getByRole("tab", { name: "GitHub" }).click();
    await run.page.getByLabel(AUTO_LABEL, { exact: true }).scrollIntoViewIfNeeded();
    const asking = await autoRowSays(run, "until you confirm");
    run.observe("rowUnconfirmed", asking);
    run.check(
      "the row says Reviewer won't review on its own until confirmed, with Confirm…",
      asking !== null &&
        (await run.page.getByRole("button", { name: "Confirm…", exact: true }).count()) === 1,
      asking,
    );
    await run.page.getByRole("button", { name: "Confirm…", exact: true }).scrollIntoViewIfNeeded();
    await run.shot("settings-needs-confirm");

    // Off needs no dialog; on asks main, and Cancel leaves it off.
    const toggle = run.page.getByLabel(AUTO_LABEL, { exact: true });
    await toggle.click();
    await until(() => (settingsFile(run).autoReview?.on === undefined ? true : null));
    run.check("turning it off shows no dialog", (await dialogsShown(run.app)).length === 0, null);
    await toggle.click();
    const cancelled = await until(async () => {
      const shown = await dialogsShown(run.app);
      return shown.length === 1 ? shown : null;
    });
    await run.page.waitForTimeout(1000);
    run.observe("dialogOn", cancelled?.[0] ?? null);
    run.check(
      "turning it on shows main's dialog with the command and the limits; Cancel leaves it off",
      cancelled?.[0]?.message ===
        "Run this command on its own for new review requests from anyone, up to 800 changed lines, at most 1 a day?" &&
        cancelled[0].detail.startsWith(`${AUTO_LINE}\n\n`) &&
        cancelled[0].onWindow &&
        settingsFile(run).autoReview?.on === undefined &&
        (await autoStatus(run.page)).consent === null,
      { dialog: cancelled?.[0] ?? null, file: settingsFile(run).autoReview ?? null },
    );
    await answerDialogs(run.app, 0);
    await toggle.click();
    const confirmedFile = await until(() =>
      settingsFile(run).autoReview?.on === true ? settingsFile(run).autoReview : null,
    );
    const consented = await autoStatus(run.page);
    run.check(
      "confirmed, it is on and main keeps the line and the limits it was confirmed for",
      confirmedFile !== null &&
        (await dialogsShown(run.app)).length === 2 &&
        consented.consent?.line === AUTO_LINE &&
        consented.consent.limits.perDay === 1,
      { file: confirmedFile, consent: consented.consent },
    );
    // A higher cap is a looser limit: main asks again, and Cancel keeps the cap.
    await chooseInterval(
      run,
      run.page.getByRole("button", { name: "Reviews started automatically a day" }),
      "2 a day",
    );
    const raised = await until(async () => {
      const shown = await dialogsShown(run.app);
      return shown.length === 3 ? shown[2] : null;
    });
    await run.page.waitForTimeout(1000);
    run.check(
      "raising the cap asks main again, and Cancel keeps one a day",
      raised?.message.includes("at most 2 a day") === true &&
        settingsFile(run).autoReview?.perDay === 1,
      { dialog: raised, file: settingsFile(run).autoReview ?? null },
    );
    await closeSettings(run.page);

    // Two requests in one check: one review starts, the other waits for the reader.
    run.standIn.setTable(autoTable(flow, [AUTO_PRS.first, AUTO_PRS.second]));
    const burst = await wakeCheck(run, "two requests");
    const recorded = await until(() => autoRecordings(run.appHome)[0] ?? null, 90_000);
    const status = await until(async () => {
      const now = await autoStatus(run.page);
      return now.last === null ? null : now;
    }, 30_000);
    run.observe("autoStatus", status);
    run.observe("recording", recorded === null ? null : { argv: recorded.argv, cwd: recorded.cwd });
    const prUrl = `https://github.com/${PR.owner}/${PR.repo}/pull/${AUTO_PRS.first.number}`;
    run.check(
      "the reader's command ran once, for the first request, with its values, in its worktree",
      wakeRan(burst) &&
        recorded !== null &&
        recorded.argv[0] === prUrl &&
        recorded.argv[2] === "main" &&
        recorded.argv[3] === AUTO_PRS.first.title &&
        recorded.cwd === flow.worktree,
      recorded === null
        ? null
        : { argv: recorded.argv, cwd: recorded.cwd, worktree: flow.worktree },
    );
    run.check(
      "main's record: 1 today, the last start the first request, the second skipped one at a time",
      status?.today === 1 &&
        status.last?.pullRequest.number === AUTO_PRS.first.number &&
        status.lastSkip?.skip.kind === "oneAtATime" &&
        status.lastSkip.skip.pullRequest.number === AUTO_PRS.second.number,
      status,
    );
    const told = await until(async () => {
      const seen = await recordedTelling(run.app);
      return seen.notifications.some((each) => each.title.startsWith("Reviewing")) ? seen : null;
    });
    run.observe("notifications", told?.notifications ?? null);
    run.check(
      "the notification says it is reviewing the first request automatically, silent",
      told?.notifications.at(-1)?.title ===
        `Reviewing ${PR.owner}/${PR.repo} #${AUTO_PRS.first.number} automatically` &&
        told.notifications.at(-1)?.body === AUTO_PRS.first.title &&
        told.notifications.at(-1)?.silent === true,
      told?.notifications ?? null,
    );
    const queue = queueSection(run.page);
    const working = await until(async () => {
      const text = await queue.innerText();
      return text.includes("Your agent is reviewing") ? text : null;
    }, 30_000);
    run.check(
      "the first request's row reads Your agent is reviewing, the second offers Review",
      working !== null &&
        (await queue.getByRole("button", { name: "Review", exact: true }).count()) === 1,
      working ?? (await queue.innerText()),
    );
    await run.app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.setSize(800, 500);
    });
    await run.shot("start-page");

    // A later check with nothing new starts nothing.
    const quiet = await wakeCheck(run, "nothing new");
    await run.page.waitForTimeout(3000);
    run.check(
      "a later check with nothing new runs nothing more",
      wakeRan(quiet) && autoRecordings(run.appHome).length === 1,
      autoRecordings(run.appHome).length,
    );

    // Settings ▸ GitHub's row, on and then off, at 800×500.
    await clickMenu(run.app, ["Reviewer", "Settings…"]);
    await run.page.getByRole("tab", { name: "GitHub" }).click();
    await run.page.getByLabel(AUTO_LABEL, { exact: true }).scrollIntoViewIfNeeded();
    const onRow = await autoRowSays(run, "1 of 1 today");
    run.observe("rowOn", onRow);
    run.check(
      "Settings' row says 1 of 1 today, the last review, and the skip",
      onRow?.includes(`Last: ${PR.owner}/${PR.repo} #${AUTO_PRS.first.number}`) === true &&
        onRow.includes(
          `Skipped ${PR.owner}/${PR.repo} #${AUTO_PRS.second.number}: another review was still running.`,
        ),
      onRow,
    );
    await run.page.evaluate(() =>
      document
        .querySelector('[data-auto-review-row] [role="status"]')
        ?.scrollIntoView({ block: "end" }),
    );
    await run.shot("settings-on");
    await run.page.getByLabel(AUTO_LABEL, { exact: true }).click();
    const offRow = await autoRowSays(run, "within limits you set");
    const offFile = settingsFile(run).autoReview ?? null;
    run.check(
      "turned off, the knobs go and settings.json keeps only the cap",
      offRow !== null &&
        !offRow.includes("At most") &&
        JSON.stringify(offFile) === JSON.stringify({ perDay: 1 }),
      { row: offRow, file: offFile },
    );
    await run.shot("settings-off");
    // Off forgot the consent, so on asks again; confirmed, for the relaunch below.
    await answerDialogs(run.app, 0);
    await run.page.getByLabel(AUTO_LABEL, { exact: true }).click();
    const again = await until(async () =>
      settingsFile(run).autoReview?.on === true ? (await dialogsShown(run.app)).length : null,
    );
    run.check("turned on again after off, main asks again", again === 4, again);
    await closeSettings(run.page);

    // Stop the run, relaunch: the day's cap holds.
    const stopped = await run.page.evaluate(
      (pullRequest) =>
        window.reviewer.stopAgentCommand({ target: { kind: "pullRequest", pullRequest } }),
      PR,
    );
    run.observe("stopped", stopped);
    run.standIn.setTable(autoTable(flow, [AUTO_PRS.first, AUTO_PRS.second]));
    await run.relaunch({ argv: [EXPOSE_GC] });
    await installTellRecorders(run.app, "show");
    await until(async () => {
      const now = await watchStatus(run.page);
      return now.lastCheck === null ? null : now;
    }, 30_000);
    run.standIn.setTable(autoTable(flow, [AUTO_PRS.first, AUTO_PRS.second, AUTO_PRS.third]));
    const capped = await wakeCheck(run, "after a relaunch");
    const afterCap = await until(async () => {
      const now = await autoStatus(run.page);
      return now.lastSkip?.skip.kind === "dailyCap" ? now : null;
    }, 30_000);
    await run.page.waitForTimeout(3000);
    run.observe("afterRelaunch", afterCap);
    run.check(
      "after a relaunch a third request is skipped for the day's cap, and nothing runs",
      wakeRan(capped) &&
        afterCap?.today === 1 &&
        afterCap.lastSkip?.skip.pullRequest.number === AUTO_PRS.third.number &&
        autoRecordings(run.appHome).length === 1,
      { status: afterCap, recordings: autoRecordings(run.appHome).length },
    );
    run.observe("telling", await recordedTelling(run.app));
  },
};

WATCH_SCENARIOS["auto-review"] = autoScenario;
