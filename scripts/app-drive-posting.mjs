import {
  auditGhCalls,
  clickMenu,
  connectionSentence,
  connectionSentenceNow,
  graphqlAnswer,
  openedAfter,
  PR,
  STAND_IN_LOGIN,
  until,
} from "./app-drive-lib.mjs";
import {
  BAD_CREDENTIALS,
  CONNECTED,
  countPendingMarks,
  enterDiff,
  LEFT_OUT,
  MIN_WINDOW,
  PENDING_MARK,
  PENDING_REVIEW_NODE,
  pendingRows,
  POSTING_DRAFT,
  postingFixture,
  postingTable,
  PULL_REQUEST_NODE,
  summaryEntry,
  threadAnswer,
  THREADS,
  threadsAsked,
} from "./app-drive-fixtures.mjs";

const POST_LABEL = `Post to ${PR.owner}/${PR.repo}#${PR.number} as a pending draft`;

const OUTSIDE_NOTE = "Not in GitHub's diff";

function pendingHoldingFirst(repo) {
  const [first] = POSTING_DRAFT.comments;
  const [made] = THREADS;
  return {
    repository: {
      pullRequest: {
        id: PULL_REQUEST_NODE,
        reviews: {
          nodes: [
            {
              id: PENDING_REVIEW_NODE,
              viewerDidAuthor: true,
              commit: { oid: repo.head },
              comments: {
                pageInfo: { hasNextPage: false },
                nodes: [
                  {
                    id: made.comment,
                    path: first.file,
                    line: first.endLine,
                    originalLine: first.endLine,
                    startLine: null,
                    originalStartLine: null,
                    body: first.postable,
                    url: made.url,
                  },
                ],
              },
            },
          ],
        },
        reviewThreads: {
          nodes: [
            { diffSide: "RIGHT", startDiffSide: null, comments: { nodes: [{ id: made.comment }] } },
          ],
        },
      },
    },
  };
}

const SHEET_ENTRY = /^Post to GitHub…(, \d+ comments? ready)?$/u;

function summaryEntryReads(page, expected) {
  return until(async () => {
    const entry = summaryEntry(page);
    return (await entry.count()) === 1 && (await entry.innerText()).trim() === expected
      ? expected
      : null;
  }, 20_000);
}

async function summaryEntryText(page) {
  const entry = summaryEntry(page);
  return (await entry.count()) === 1 ? (await entry.innerText()).trim() : null;
}

const SHEET_GROUPS = ["Ready", "Held back", "On GitHub", "Can't post"];

function sheetGroups(page) {
  return page.evaluate((groups) => {
    const dialog = [...document.querySelectorAll('[role="dialog"]')].find(
      (element) => element.querySelector('[aria-label="Comments for the author"]') !== null,
    );
    if (dialog === undefined) {
      return null;
    }
    return Object.fromEntries(
      groups.map((title) => {
        const section = [...dialog.querySelectorAll("section")].find(
          (element) => element.getAttribute("aria-label") === title,
        );
        const rows = section === undefined ? [] : [...section.querySelectorAll("li")];
        return [title, rows.map((row) => row.querySelector("button")?.textContent?.trim() ?? "")];
      }),
    );
  }, SHEET_GROUPS);
}

function sheetShows(page, expected) {
  const want = JSON.stringify(
    Object.fromEntries(
      SHEET_GROUPS.map((title) => [title, [...(expected[title] ?? [])].toSorted()]),
    ),
  );
  return until(async () => {
    const seen = await sheetGroups(page);
    if (seen === null) {
      return null;
    }
    const sorted = Object.fromEntries(
      SHEET_GROUPS.map((title) => [title, [...seen[title]].toSorted()]),
    );
    return JSON.stringify(sorted) === want ? seen : null;
  }, 20_000);
}

function sheetRow(page, location) {
  return page
    .getByRole("dialog")
    .locator("li")
    .filter({ has: page.getByRole("button", { name: location, exact: true }) });
}

function pendingRowsRead(page, expected) {
  const want = JSON.stringify(expected);
  return until(async () => {
    const rows = await pendingRows(page);
    return JSON.stringify(rows) === want ? rows : null;
  }, 20_000);
}

async function jumpLanded(page, body) {
  const read = () =>
    page.evaluate((text) => {
      const cards = [...document.querySelectorAll("p, div, span")]
        .filter(
          (element) =>
            element.textContent?.trim() === text &&
            ![...element.children].some((child) => child.textContent?.trim() === text) &&
            element.closest('[role="region"][aria-label="Diff"]') !== null,
        )
        .map((element) => {
          const box = element.getBoundingClientRect();
          return { top: Math.round(box.top), bottom: Math.round(box.bottom) };
        });
      const viewport = window.innerHeight;
      const wayBack = document.querySelector('button[aria-label="Back"]:not([disabled])') !== null;
      const inView = cards.some((card) => card.top >= 0 && card.bottom <= viewport);
      return { cards, viewport, wayBack, landed: inView && wayBack };
    }, body);
  return (
    (await until(async () => {
      const seen = await read();
      return seen.landed ? seen : null;
    }, 5000)) ?? (await read())
  );
}

function signInLostTable(posting) {
  const table = postingTable(posting);
  return {
    ...table,
    auth: {
      hosts: {
        "github.com": [
          {
            state: "error",
            error: "The token in keyring is invalid.",
            active: true,
            host: "github.com",
            login: STAND_IN_LOGIN,
            tokenSource: "keyring",
            gitProtocol: "https",
          },
        ],
      },
    },
    api: Object.fromEntries(Object.keys(table.api).map((key) => [key, [BAD_CREDENTIALS]])),
  };
}

function batchStopped({ answers, held, line, holdingFirst = false }) {
  return {
    standIn: (fixtures) => {
      const posting = postingFixture(fixtures);
      const table = postingTable(posting);
      return {
        ...table,
        api: {
          ...table.api,
          "POST graphql AddPendingThread": answers,
          ...(holdingFirst
            ? { "POST graphql PendingReview": [graphqlAnswer(pendingHoldingFirst(posting.repo))] }
            : {}),
        },
      };
    },
    settings: () => ({}),
    argv: (fixtures) => [postingFixture(fixtures).artifact],
    run: async (run) => {
      const { page } = run;
      await page.locator('section[aria-label^="Pull request "]').first().waitFor();
      await summaryEntry(page).click();
      const primary = page.getByRole("dialog").getByRole("button", { name: "Post 3 as drafts" });
      await primary.waitFor({ timeout: 20_000 });
      await primary.click();
      const drawn = await until(
        async () => ((await drawnCount(page, line)) > 0 ? true : null),
        20_000,
      );
      const groups = await sheetGroups(page);
      const sheetText = await page.getByRole("dialog").innerText();
      run.observe("sheetAfterBatch", { groups, sheetText });
      run.check(`over the sheet, the stopped batch says: ${line}`, drawn === true, sheetText);
      const notPosted = await drawnCount(page, NOT_POSTED);
      const shownOnGitHub = groups?.["On GitHub"]?.length ?? null;
      const left = 3 - held;
      run.check(
        `the sheet agrees: ${held} under On GitHub, ${left} under Ready, each saying Not posted`,
        shownOnGitHub === held && groups?.Ready?.length === left && notPosted === left,
        { groups, notPosted },
      );
      const stated = statedOnGitHub(line);
      run.check(
        "the number the line says are on GitHub is the number the sheet lists under On GitHub",
        drawn === true &&
          (stated === null ? shownOnGitHub === 0 || shownOnGitHub === 3 : stated === shownOnGitHub),
        { line, stated, shownOnGitHub },
      );
      run.check(
        "the line never says a comment the sheet lists under On GitHub was not posted",
        drawn === true &&
          (shownOnGitHub === 0 || !SAYS_NONE_WENT.test(line)) &&
          (shownOnGitHub !== 3 || !SAYS_ONE_IS_MISSING.test(line)),
        { line, shownOnGitHub },
      );
      run.check(
        "the sheet never says nothing was posted",
        !sheetText.includes("nothing was posted"),
        sheetText,
      );
      const threads = threadsAsked(run.standIn);
      run.observe("threadsAsked", threads);
      run.check(
        `the stand-in was asked for ${answers.length} threads and no more`,
        threads.length === answers.length,
        threads,
      );
      await run.shot("sheet");
      await page.keyboard.press("Escape");
      await until(async () => ((await sheetGroups(page)) === null ? true : null));
      const foot = await drawnCount(page, line);
      const anywhere = await page.evaluate(() => document.body.innerText);
      run.observe("footLine", foot);
      run.check(
        "the rail's foot says the same line once, and nothing on screen says nothing was posted",
        foot === 1 && !anywhere.includes("nothing was posted"),
        { foot, nothingWasPosted: anywhere.includes("nothing was posted") },
      );
      await run.shot("rail");
    },
  };
}

function statedOnGitHub(line) {
  const count = /^(\d+) of 3 comments? (?:is|are) on GitHub\./u.exec(line)?.[1];
  return count === undefined ? null : Number(count);
}

const SAYS_NONE_WENT = /nothing was posted|was not posted/u;

const SAYS_ONE_IS_MISSING = /\b(?:is|are) not\b|never tried|not posted/u;

const SIGN_IN_WAY_OUT = "Run gh auth login in Terminal.";

const SUBMITTED_MEANWHILE =
  "Your pending review was submitted on GitHub while Reviewer was adding to it. The comment being added went out with it, and Reviewer stopped there.";

const REFUSED_POST = `gh's sign-in stopped working, so the comment was not posted. ${SIGN_IN_WAY_OUT}`;

const NO_WAY_TO_POST = "To post these to the pull request, connect gh in Settings ▸ GitHub.";

const NOTICES = "Reviewer notices on its own when you're done.";

const STOPPED_WORKING = `gh is installed but not signed in. ${NOTICES}`;

const NOT_POSTED = "Not posted";

function commandIn(sentence) {
  return /\bRun (.+?) in Terminal\b/u.exec(sentence ?? "")?.[1] ?? null;
}

const REFUSED_LEAD = "gh's sign-in stopped working";

async function commandNamed(page, lead) {
  const drawn = await page.evaluate(
    (wanted) =>
      [...document.querySelectorAll("span, p")]
        .map((element) => element.textContent?.trim() ?? "")
        .find((text) => text.startsWith(wanted)) ?? null,
    lead,
  );
  return commandIn(drawn);
}

async function settingsStepCommand(page) {
  const names = await page
    .getByRole("dialog")
    .getByRole("button", { name: /^Copy /u })
    .evaluateAll((buttons) => buttons.map((button) => button.getAttribute("aria-label") ?? ""));
  return names.length === 1 ? names[0].replace(/^Copy /u, "") : null;
}

function drawnCount(page, text) {
  return page.evaluate(
    (wanted) =>
      [...document.querySelectorAll("span, p")].filter(
        (element) =>
          element.textContent?.trim() === wanted &&
          ![...element.children].some((child) => child.textContent?.trim() === wanted),
      ).length,
    text,
  );
}

function runsSince(standIn, from) {
  return standIn
    .calls()
    .slice(from)
    .flatMap((call) => {
      if (!Array.isArray(call.argv)) {
        return [];
      }
      if (call.argv[0] === "auth") {
        return ["auth status"];
      }
      return call.argv[0] === "api" ? [`api ${call.argv.at(-1)}`] : [call.argv.join(" ")];
    });
}

const GH_STATES = [
  {
    name: "never-signed-in",
    table: (signedIn) => ({ ...signedIn, auth: { hosts: {} } }),
    gh: { kind: "signedOut" },
    sentence: STOPPED_WORKING,
    waitMs: 15_000,
  },
  {
    name: "too-old",
    table: (signedIn) => ({ ...signedIn, version: "2.80.0" }),
    gh: { kind: "tooOld" },
    sentence: `This gh is too old: Reviewer needs 2.81.0 or newer. ${NOTICES}`,
    waitMs: 15_000,
  },
  {
    name: "sign-in-check-hangs",
    table: (signedIn) => ({ ...signedIn, authHang: true }),
    gh: { kind: "signedOut" },
    sentence: STOPPED_WORKING,
    waitMs: 40_000,
  },
];

async function bothInWindow(page, locators) {
  const size = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
  for (const locator of locators) {
    const box = await locator.boundingBox();
    if (
      box === null ||
      box.x < 0 ||
      box.y < 0 ||
      box.x + box.width > size.width ||
      box.y + box.height > size.height
    ) {
      return false;
    }
  }
  return true;
}

export const POSTING_SCENARIOS = {
  "post-through-gh": {
    standIn: (fixtures) => postingTable(postingFixture(fixtures)),
    settings: () => ({}),
    argv: (fixtures) => [postingFixture(fixtures).artifact],
    run: async (run) => {
      await run.page.locator('section[aria-label^="Pull request "]').first().waitFor();
      const readyAlone = await summaryEntryReads(run.page, "Post 3 to GitHub…");
      const pendingAlone = await pendingRows(run.page);
      run.observe("summaryReady", { entry: await summaryEntryText(run.page), pendingAlone });
      run.check(
        "with nothing pending, the Findings heading offers Post 3 to GitHub… and the pull request block draws no pending line",
        readyAlone !== null && pendingAlone.length === 0,
        { entry: await summaryEntryText(run.page), pendingAlone },
      );
      await run.shot("summary-ready");
      await summaryEntry(run.page).click();
      const fromOverview = await sheetShows(run.page, {
        Ready: ["retry.ts:1-2", "retry.ts:6", "widget.ts:4"],
        "Can't post": [`${LEFT_OUT}:3`],
      });
      run.observe("sheetFromSummary", fromOverview ?? (await sheetGroups(run.page)));
      run.check(
        "the Summary's Post 3 to GitHub… opens this review's sheet, the three under Ready",
        fromOverview !== null,
        fromOverview ?? (await sheetGroups(run.page)),
      );
      await run.page.keyboard.press("Escape");
      await until(async () => ((await sheetGroups(run.page)) === null ? true : null));
      const magic = "Three is a magic number.";
      const railRow = run.page.locator("button[aria-current]").filter({ hasText: magic });
      await run.page.getByText("4 comments", { exact: true }).click();
      await railRow.click();
      const fromRail = await jumpLanded(run.page, magic);
      run.observe("jumpFromSummaryByRail", fromRail);
      run.check(
        "from the Summary, the rail's row for widget.ts:4 opens the diff with its card on screen and Back enabled",
        fromRail.landed,
        fromRail,
      );
      await run.page.getByText("4 comments", { exact: true }).click();
      await run.page.keyboard.press("o");
      await run.page.locator('section[aria-label^="Pull request "]').first().waitFor();
      await summaryEntry(run.page).click();
      await sheetShows(run.page, {
        Ready: ["retry.ts:1-2", "retry.ts:6", "widget.ts:4"],
        "Can't post": [`${LEFT_OUT}:3`],
      });
      await sheetRow(run.page, "widget.ts:4")
        .getByRole("button", { name: "widget.ts:4", exact: true })
        .click();
      const fromSheet = await jumpLanded(run.page, magic);
      const sheetClosed =
        (await until(async () => ((await sheetGroups(run.page)) === null ? true : null))) === true;
      run.observe("jumpFromSummaryBySheet", { ...fromSheet, sheetClosed });
      run.check(
        "from the Summary, the sheet's widget.ts:4 closes the sheet and opens the diff with its card on screen and Back enabled",
        fromSheet.landed && sheetClosed,
        { ...fromSheet, sheetClosed },
      );
      await run.shot("jump-from-summary-by-sheet");
      await enterDiff(run);
      const posts = run.page.getByRole("button", { name: POST_LABEL });
      const outsideNote = await until(async () => {
        const notes = await run.page.getByText(OUTSIDE_NOTE, { exact: true }).count();
        return notes > 0 ? notes : null;
      });
      const offered = await until(async () => {
        const count = await posts.count();
        return count > 0 ? count : null;
      });
      run.observe("outsideNotes", outsideNote);
      run.observe("postButtonsOffered", offered);
      run.observe(
        "refusalForLineOutsideGitHubDiff",
        outsideNote !== null && offered === 3
          ? "not offered: the card says Not in GitHub's diff and draws no Post"
          : "offered Post",
      );
      run.check(
        `the ${LEFT_OUT} comment is not offered Post and says ${OUTSIDE_NOTE}; the other three are`,
        outsideNote === 1 && offered === 3,
        { outsideNote, offered },
      );
      await run.shot("before-post");

      const held = "retry.ts:1-2";
      const fromRow = "retry.ts:6";
      const byButton = "widget.ts:4";
      const leftOut = `${LEFT_OUT}:3`;
      const page = run.page;
      const railEntry = page.getByRole("button", { name: SHEET_ENTRY });
      const entryName = await until(async () =>
        (await railEntry.count()) === 1 ? await railEntry.getAttribute("aria-label") : null,
      );
      run.observe("railEntry", entryName);
      run.check(
        "the rail's foot offers one way to post, Post to GitHub…, with the three ready",
        entryName === "Post to GitHub…, 3 comments ready",
        entryName,
      );
      await railEntry.click();
      const sheetFirst = await sheetShows(page, {
        Ready: [fromRow, held, byButton],
        "Can't post": [leftOut],
      });
      run.observe("sheetOpened", sheetFirst ?? (await sheetGroups(page)));
      run.check(
        `the sheet lists the three under Ready and ${leftOut} under Can't post`,
        sheetFirst !== null,
        sheetFirst ?? (await sheetGroups(page)),
      );
      const focused = () =>
        page.evaluate(() => {
          const active = document.activeElement;
          return {
            inSheet: active?.closest('[role="dialog"]') != null,
            element:
              active === null
                ? null
                : `${active.tagName} ${active.getAttribute("aria-label") ?? ""}`,
          };
        });
      const focusInSheet =
        (await until(async () => {
          const now = await focused();
          return now.inSheet ? now : null;
        })) ?? (await focused());
      run.observe("focusInSheet", focusInSheet);
      run.check("focus lands in the sheet", focusInSheet.inSheet, focusInSheet);
      await run.shot("sheet-opened");

      await sheetRow(page, held).getByRole("button", { name: "Hold back", exact: true }).click();
      const afterHold = await sheetShows(page, {
        Ready: [fromRow, byButton],
        "Held back": [held],
        "Can't post": [leftOut],
      });
      run.observe("sheetAfterHoldBack", afterHold ?? (await sheetGroups(page)));
      run.check(
        `Hold back moves ${held} under Held back`,
        afterHold !== null,
        afterHold ?? (await sheetGroups(page)),
      );
      await run.shot("sheet-held-back");

      await sheetRow(page, fromRow)
        .getByRole("button", {
          name: `Post this comment to ${PR.owner}/${PR.repo}#${PR.number} as a pending draft`,
        })
        .click();
      const afterRow = await sheetShows(page, {
        Ready: [byButton],
        "Held back": [held],
        "On GitHub": [fromRow],
        "Can't post": [leftOut],
      });
      run.observe("sheetAfterRowPost", afterRow ?? (await sheetGroups(page)));
      run.check(
        `Post on ${fromRow}'s row moves it under On GitHub`,
        afterRow !== null,
        afterRow ?? (await sheetGroups(page)),
      );
      await run.shot("sheet-posted-from-row");

      const primary = page.getByRole("dialog").getByRole("button", { name: "Post 1 as a draft" });
      const primaryCount = await primary.count();
      run.observe("primaryAfterRowPost", primaryCount);
      run.check(
        "the primary button offers the one comment left: Post 1 as a draft",
        primaryCount === 1,
        primaryCount,
      );
      await primary.click();
      const afterBatch = await sheetShows(page, {
        "Held back": [held],
        "On GitHub": [fromRow, byButton],
        "Can't post": [leftOut],
      });
      const primaryLeft = await page
        .getByRole("dialog")
        .getByRole("button", { name: /^Post \d+ /u })
        .count();
      run.observe("sheetAfterPrimary", afterBatch ?? (await sheetGroups(page)));
      run.check(
        "the primary button posts the Ready group, and with nothing ready it is gone",
        afterBatch !== null && primaryLeft === 0,
        { groups: afterBatch ?? (await sheetGroups(page)), primaryLeft },
      );
      await run.shot("sheet-posted-rest");

      const threadsSoFar = threadsAsked(run.standIn);
      run.observe("threadsAfterPrimary", threadsSoFar);
      run.check(
        "the stand-in recorded one thread for each of the two sent, none for the held-back one",
        JSON.stringify(threadsSoFar.toSorted()) === JSON.stringify(["retry.ts:6", "widget.ts:4"]),
        threadsSoFar,
      );

      await page.keyboard.press("Escape");
      const closed = await until(async () => ((await sheetGroups(page)) === null ? true : null));
      run.observe("escapeClosesSheet", closed);
      run.check("Escape closes the sheet", closed === true, closed);
      const afterTwo = await countPendingMarks(page, 2);
      run.observe("marksAfterSheetPosts", afterTwo);
      run.check(
        "the two cards posted from the sheet read Pending on GitHub, each mark a link",
        afterTwo?.length === 2 && afterTwo.every((mark) => mark.link),
        afterTwo,
      );
      if (afterTwo !== null) {
        await page.getByRole("button", { name: PENDING_MARK }).first().click();
        const openedFromMark = await openedAfter(run.app, 0);
        run.observe("openedFromMark", openedFromMark);
        run.check(
          "clicking a card's mark asks the OS to open an address GitHub gave",
          openedFromMark?.length === 1 &&
            [THREADS[0].url, THREADS[1].url].includes(openedFromMark[0]),
          openedFromMark,
        );
      }

      const entryAgain = await until(async () =>
        (await railEntry.count()) === 1 ? await railEntry.getAttribute("aria-label") : null,
      );
      run.observe("railEntryWithNothingReady", entryAgain);
      await railEntry.click();
      const reopened = await sheetShows(page, {
        "Held back": [held],
        "On GitHub": [fromRow, byButton],
        "Can't post": [leftOut],
      });
      const footer = await page.getByRole("dialog").innerText();
      run.observe("sheetReopened", reopened ?? (await sheetGroups(page)));
      run.check(
        "opened again, the sheet shows the two under On GitHub, says two drafts are pending, and offers Submit review…",
        reopened !== null &&
          footer.includes("2 drafts pending") &&
          footer.includes("Submit review…"),
        { groups: reopened ?? (await sheetGroups(page)), footer },
      );
      await run.shot("sheet-reopened");

      await sheetRow(page, held).getByRole("button", { name: "Include", exact: true }).click();
      const included = await sheetShows(page, {
        Ready: [held],
        "On GitHub": [fromRow, byButton],
        "Can't post": [leftOut],
      });
      run.observe("sheetAfterInclude", included ?? (await sheetGroups(page)));
      run.check(
        `Include moves ${held} back under Ready`,
        included !== null,
        included ?? (await sheetGroups(page)),
      );
      await run.shot("sheet-included");

      await page.keyboard.press("Escape");
      await until(async () => ((await sheetGroups(page)) === null ? true : null));
      await page.keyboard.press("o");
      const both = await pendingRowsRead(page, [
        "2 drafts pending on GitHub, visible only to you. Submit review…",
      ]);
      const oneReady = await summaryEntryReads(page, "Post 1 to GitHub…");
      run.observe("summaryPendingAndReady", {
        rows: both ?? (await pendingRows(page)),
        entry: await summaryEntryText(page),
      });
      run.check(
        "with two pending and one ready, the pull request block's pending line is the drafts with Submit review…, and the Findings heading offers Post 1 to GitHub…",
        both !== null && oneReady !== null,
        { rows: both ?? (await pendingRows(page)), entry: await summaryEntryText(page) },
      );
      await run.shot("summary-pending-and-ready");
      await summaryEntry(page).click();
      const reopenedFromOverview = await sheetShows(page, {
        Ready: [held],
        "On GitHub": [fromRow, byButton],
        "Can't post": [leftOut],
      });
      run.check(
        `the Summary's Post 1 to GitHub… opens the sheet again, ${held} under Ready`,
        reopenedFromOverview !== null,
        reopenedFromOverview ?? (await sheetGroups(page)),
      );
      await primary.click();
      const allSent = await sheetShows(page, {
        "On GitHub": [fromRow, held, byButton],
        "Can't post": [leftOut],
      });
      run.observe("sheetAfterIncludedPost", allSent ?? (await sheetGroups(page)));
      run.check(
        "posting it moves it under On GitHub too",
        allSent !== null,
        allSent ?? (await sheetGroups(page)),
      );
      await run.shot("sheet-all-sent");
      await page.keyboard.press("Escape");
      await until(async () => ((await sheetGroups(page)) === null ? true : null));
      const draftsAlone = await pendingRowsRead(page, [
        "3 drafts pending on GitHub, visible only to you. Submit review…",
      ]);
      const summaryEntryLeft = await summaryEntry(page).count();
      run.observe("summaryWithNothingReady", draftsAlone ?? (await pendingRows(page)));
      run.check(
        "with nothing ready, the pull request block's pending line is the drafts alone, and the Summary's Post to GitHub… is gone",
        draftsAlone !== null && summaryEntryLeft === 0,
        { rows: draftsAlone ?? (await pendingRows(page)), summaryEntryLeft },
      );
      await enterDiff(run);

      const afterAll = await countPendingMarks(page, 3);
      run.observe("marksAfterAll", afterAll);
      run.check(
        "three cards read Pending on GitHub, each mark a link, and no card offers Post",
        afterAll?.every((mark) => mark.link) === true && (await posts.count()) === 0,
        afterAll,
      );
      await run.shot("after-post-all");

      const audit = auditGhCalls(run.standIn.calls());
      const mutations = audit.filter((entry) => entry.kind === "graphql" && entry.mutation);
      const byDocument = Object.fromEntries(
        ["START_PENDING_REVIEW", "ADD_PENDING_THREAD", "DELETE_PENDING_COMMENT"].map((name) => [
          name,
          mutations.filter((entry) => entry.document === name).length,
        ]),
      );
      run.observe("mutations", byDocument);
      run.check(
        "the clicks made one start and three threads, and nothing else that writes",
        byDocument.START_PENDING_REVIEW === 1 &&
          byDocument.ADD_PENDING_THREAD === 3 &&
          byDocument.DELETE_PENDING_COMMENT === 0,
        byDocument,
      );
      const threadLines = threadsAsked(run.standIn);
      run.observe("threadLines", threadLines);
      run.check(
        `one thread per comment sent, none sent twice, none on ${LEFT_OUT}`,
        JSON.stringify(threadLines.toSorted()) ===
          JSON.stringify(["retry.ts:2", "retry.ts:6", "widget.ts:4"]),
        threadLines,
      );

      await run.relaunch();
      await run.page.locator('section[aria-label^="Pull request "]').first().waitFor();
      await enterDiff(run);
      const afterRelaunch = await countPendingMarks(run.page, 3);
      run.observe("marksAfterRelaunch", afterRelaunch);
      run.check(
        "after a relaunch, the three cards still read Pending on GitHub, each mark a link",
        afterRelaunch?.every((mark) => mark.link) === true,
        afterRelaunch,
      );
      await run.shot("after-relaunch");
      if (afterRelaunch !== null) {
        const marks = run.page.getByRole("button", { name: PENDING_MARK });
        for (let index = 0; index < 3; index += 1) {
          await marks.nth(index).click();
        }
        const opened = await until(async () => {
          const seen = await openedAfter(run.app, 0);
          return seen !== null && seen.length >= 3 ? seen : null;
        });
        run.observe("openedFromMarksAfterRelaunch", opened);
        run.check(
          "the three marks open the three addresses GitHub gave",
          JSON.stringify([...(opened ?? [])].toSorted()) ===
            JSON.stringify(THREADS.map((made) => made.url).toSorted()),
          opened,
        );
      }
    },
  },
  "submit-through-gh": {
    standIn: (fixtures) => {
      const table = postingTable(postingFixture(fixtures));
      return {
        ...table,
        api: {
          ...table.api,
          "POST graphql SubmitReview": [
            graphqlAnswer({
              submitPullRequestReview: {
                pullRequestReview: { id: PENDING_REVIEW_NODE, state: "APPROVED" },
              },
            }),
          ],
        },
      };
    },
    settings: () => ({}),
    argv: (fixtures) => [postingFixture(fixtures).artifact],
    run: async (run) => {
      const page = run.page;
      await run.app.evaluate(({ BrowserWindow }, size) => {
        BrowserWindow.getAllWindows()[0]?.setSize(size.width, size.height);
      }, MIN_WINDOW);
      await page.locator('section[aria-label^="Pull request "]').first().waitFor();
      await summaryEntryReads(page, "Post 3 to GitHub…");
      await summaryEntry(page).click();
      await sheetShows(page, {
        Ready: ["retry.ts:1-2", "retry.ts:6", "widget.ts:4"],
        "Can't post": [`${LEFT_OUT}:3`],
      });
      const dialog = page.getByRole("dialog");
      const asDrafts = dialog.getByRole("button", { name: "Post 3 as drafts" });
      const submitDoor = dialog.getByRole("button", { name: "Submit review…" });
      const footer = {
        drafts: await asDrafts.count(),
        submit: await submitDoor.count(),
        bothInWindow: await bothInWindow(page, [asDrafts, submitDoor]),
      };
      run.observe("sheetFooter", footer);
      run.check(
        "at 800×500 the sheet's footer offers Post 3 as drafts and Submit review…, both in the window",
        footer.drafts === 1 && footer.submit === 1 && footer.bothInWindow,
        footer,
      );
      await run.shot("sheet-footer-800x500");

      await submitDoor.click();
      const comment = dialog.getByRole("radio", { name: /^Comment/u });
      await until(async () => ((await comment.count()) === 1 ? true : null));
      const panel = {
        commentChosen: await comment.isChecked(),
        text: (await dialog.innerText()).replaceAll(/\s+/gu, " "),
        submitInWindow: await bothInWindow(page, [
          dialog.getByRole("button", { name: "Submit review", exact: true }),
        ]),
      };
      run.observe("submitPanel", panel);
      run.check(
        "Submit review… opens the panel on Comment, says the three go with it, and Submit is in the window",
        panel.commentChosen &&
          panel.text.includes("Posts 3 comments and submits them with your review.") &&
          panel.submitInWindow,
        panel,
      );
      await run.shot("submit-panel-800x500");

      await dialog.getByRole("radio", { name: /^Approve/u }).check();
      await dialog.getByRole("textbox").fill("Ship it once the retry has a cap.");
      await run.shot("submit-panel-approve");
      await dialog.getByRole("button", { name: "Submit review", exact: true }).click();
      const done = await until(async () => {
        const text = (await dialog.innerText()).replaceAll(/\s+/gu, " ");
        return text.includes("You approved the pull request") ? text : null;
      }, 30_000);
      run.observe("submitted", done);
      run.check(
        "the panel says the approval went, with the three comments",
        done?.includes("You approved the pull request, with 3 comments.") === true,
        done,
      );
      await run.shot("submitted");

      const writes = auditGhCalls(run.standIn.calls()).filter(
        (entry) => entry.kind === "graphql" && entry.mutation,
      );
      const order = writes.map((entry) => entry.document);
      const submit = writes.at(-1);
      run.observe("mutations", { order, submit: submit?.variables ?? null });
      run.check(
        "the stand-in recorded the start, three threads and then one submit of that review, as an approval with the summary",
        JSON.stringify(order) ===
          JSON.stringify([
            "START_PENDING_REVIEW",
            "ADD_PENDING_THREAD",
            "ADD_PENDING_THREAD",
            "ADD_PENDING_THREAD",
            "SUBMIT_REVIEW",
          ]) &&
          JSON.stringify(submit?.variables) ===
            JSON.stringify({
              reviewId: PENDING_REVIEW_NODE,
              submitAs: "APPROVE",
              body: "Ship it once the retry has a cap.",
            }),
        { order, submit: submit?.variables ?? null },
      );

      await dialog.getByRole("button", { name: "Done", exact: true }).click();
      await until(async () => ((await page.getByRole("dialog").count()) === 0 ? true : null));
      const rows = await pendingRows(page);
      run.observe("pendingAfterSubmit", rows);
      run.check(
        "after the submit, the pull request block draws no pending line",
        rows.length === 0,
        rows,
      );
    },
  },
  "post-stopped-last": batchStopped({
    answers: [threadAnswer(THREADS[0]), threadAnswer(THREADS[1]), BAD_CREDENTIALS],
    held: 2,
    line: `2 of 3 comments are on GitHub. The other one is not. gh's sign-in stopped working. ${SIGN_IN_WAY_OUT}`,
  }),
  "post-stopped-partway": batchStopped({
    answers: [threadAnswer(THREADS[0]), BAD_CREDENTIALS],
    held: 1,
    line: `1 of 3 comments is on GitHub. 1 is not, and 1 was never tried. gh's sign-in stopped working. ${SIGN_IN_WAY_OUT}`,
  }),
  "post-stopped-submitted": batchStopped({
    answers: [
      threadAnswer(THREADS[0]),
      threadAnswer(THREADS[1]),
      threadAnswer(THREADS[2], "SUBMITTED"),
    ],
    held: 3,
    line: SUBMITTED_MEANWHILE,
  }),
  "post-stopped-already-pending": batchStopped({
    holdingFirst: true,
    answers: [threadAnswer(THREADS[1]), BAD_CREDENTIALS],
    held: 2,
    line: `2 of 3 comments are on GitHub. The other one is not. gh's sign-in stopped working. ${SIGN_IN_WAY_OUT}`,
  }),
  "sign-in-lost": {
    standIn: (fixtures) => postingTable(postingFixture(fixtures)),
    settings: () => ({}),
    argv: (fixtures) => [postingFixture(fixtures).artifact],
    run: async (run) => {
      const posting = postingFixture(run.fixtures);
      const { page } = run;
      await page.locator('section[aria-label^="Pull request "]').first().waitFor();
      await enterDiff(run);
      const posts = page.getByRole("button", { name: POST_LABEL });
      const railEntry = page.getByRole("button", { name: SHEET_ENTRY });
      const offered = await until(async () => ((await posts.count()) === 3 ? 3 : null));
      run.observe("postOfferedWhileSignedIn", offered);
      run.check("with gh signed in, Post is offered on the three cards", offered === 3, offered);
      await run.shot("signed-in");

      const callsBefore = run.standIn.calls().length;
      run.standIn.setTable(signInLostTable(posting));
      await page.evaluate(() => {
        globalThis.rigFocusEvents = 0;
        window.addEventListener("focus", () => {
          globalThis.rigFocusEvents += 1;
        });
      });
      await posts.first().click();

      const refused = await until(async () =>
        (await drawnCount(page, REFUSED_POST)) > 0 ? true : null,
      );
      run.observe("refusedSentenceShown", refused === true ? REFUSED_POST : null);
      run.check(
        "the refused post says gh's sign-in stopped working, so the comment was not posted, and to Check again",
        refused === true,
        refused,
      );
      const gone = await until(async () => {
        const left = { post: await posts.count(), railEntry: await railEntry.count() };
        return left.post === 0 && left.railEntry === 0 ? left : null;
      });
      const after = {
        post: await posts.count(),
        railEntry: await railEntry.count(),
        refusedSentence: await drawnCount(page, REFUSED_POST),
        noWayToPostHint: await drawnCount(page, NO_WAY_TO_POST),
        focusEvents: await page.evaluate(() => globalThis.rigFocusEvents),
        dialogsOpen: await page.getByRole("dialog").count(),
      };
      run.observe("afterRefusedPost", after);
      run.check(
        "then, with no focus change and Settings never opened, no card offers Post and the rail offers no Post to GitHub…",
        gone !== null && after.focusEvents === 0 && after.dialogsOpen === 0,
        after,
      );
      run.check(
        "the foot says it in one sentence: the refused post's, which names Settings ▸ GitHub, and no second no-way-to-post line under it",
        after.refusedSentence === 1 && after.noWayToPostHint === 0 && after.post === 0,
        after,
      );
      const runs = runsSince(run.standIn, callsBefore);
      run.observe("ghRunsAfterSignInLost", runs);
      const firstApi = runs.findIndex((entry) => entry.startsWith("api "));
      run.check(
        "main read gh's sign-in again (auth status) after the post's call was refused",
        firstApi !== -1 && runs.slice(firstApi + 1).includes("auth status"),
        runs,
      );
      await run.shot("sign-in-lost");

      await clickMenu(run.app, ["Reviewer", "Settings…"]);
      await page.getByRole("tab", { name: "GitHub" }).click();
      const stopped = await connectionSentence(run);
      run.observe("settingsSentenceAfterSignInLost", stopped);
      run.check(
        "Settings ▸ GitHub says gh's sign-in has stopped working",
        stopped === STOPPED_WORKING,
        stopped,
      );
      const railCommand = await commandNamed(page, REFUSED_LEAD);
      const settingsCommand = await settingsStepCommand(page);
      run.observe("commandsWhileRefused", { rail: railCommand, settings: settingsCommand });
      run.check(
        "while the sign-in is refused, the rail and Settings ▸ GitHub name the same command",
        railCommand !== null && railCommand === settingsCommand,
        { rail: railCommand, settings: settingsCommand },
      );
      await run.shot("settings-stopped-working");

      run.standIn.setTable(postingTable(posting));
      await page.keyboard.press("Escape");
      await clickMenu(run.app, ["Reviewer", "Settings…"]);
      await page.getByRole("tab", { name: "GitHub" }).click();
      const connected = await until(async () =>
        (await connectionSentenceNow(page)) === CONNECTED ? CONNECTED : null,
      );
      run.observe("settingsSentenceAfterCheckAgain", connected);
      run.check(
        `after Settings opened again, Settings ▸ GitHub says ${CONNECTED}`,
        connected === CONNECTED,
        connected,
      );
      await page.keyboard.press("Escape");
      const back = await until(async () => ((await posts.count()) === 3 ? 3 : null));
      run.observe("postOfferedAfterCheckAgain", back);
      run.check("Post is offered on the three cards again", back === 3, back);
      const cleared = await until(async () => {
        const left = {
          refusedSentence: await drawnCount(page, REFUSED_POST),
          notPosted: await drawnCount(page, NOT_POSTED),
        };
        return left.refusedSentence === 0 && left.notPosted === 0 ? left : null;
      });
      const leftAfter = cleared ?? {
        refusedSentence: await drawnCount(page, REFUSED_POST),
        notPosted: await drawnCount(page, NOT_POSTED),
      };
      run.observe("refusalAfterCheckAgain", leftAfter);
      run.check(
        "after Settings opened again, the rail no longer says the sign-in was refused, and no card says Not posted",
        cleared !== null,
        leftAfter,
      );
      await run.shot("signed-in-again");
    },
  },
  "gh-states": {
    standIn: (fixtures) => postingTable(postingFixture(fixtures)),
    settings: () => ({}),
    argv: (fixtures) => [postingFixture(fixtures).artifact],
    run: async (run) => {
      const table = postingTable(postingFixture(run.fixtures));
      await run.page.locator('section[aria-label^="Pull request "]').first().waitFor();
      await enterDiff(run);
      const offered = await until(async () =>
        (await run.page.getByRole("button", { name: POST_LABEL }).count()) === 3 ? 3 : null,
      );
      run.observe("postOfferedWhileSignedIn", offered);
      run.check("with gh signed in, Post is offered on the three cards", offered === 3, offered);

      for (const [index, state] of GH_STATES.entries()) {
        run.standIn.setTable(state.table(table));
        if (index === 0) {
          await run.relaunch();
        }
        const page = run.page;
        const posts = page.getByRole("button", { name: POST_LABEL });
        const railEntry = page.getByRole("button", { name: SHEET_ENTRY });
        await clickMenu(run.app, ["Reviewer", "Settings…"]);
        await page.getByRole("tab", { name: "GitHub" }).click();
        const sentence = await until(
          async () =>
            (await connectionSentenceNow(page)) === state.sentence ? state.sentence : null,
          state.waitMs,
        );
        const drawn = sentence ?? (await connectionSentenceNow(page));
        const status = await page.evaluate(() => window.reviewer.getGitHubStatus());
        run.observe(`${state.name}`, { sentence: drawn, status });
        run.check(
          `${state.name}: github:status reads ${JSON.stringify(state.gh)}`,
          JSON.stringify(status) === JSON.stringify(state.gh),
          status,
        );
        run.check(
          `${state.name}: Settings ▸ GitHub says what lib/github-connection.ts says for it`,
          sentence === state.sentence,
          drawn,
        );
        await run.shot(state.name);
        await page.keyboard.press("Escape");
        const left = await until(async () => {
          const now = { post: await posts.count(), railEntry: await railEntry.count() };
          return now.post === 0 && now.railEntry === 0 ? now : null;
        });
        run.check(
          `${state.name}: no card offers Post and the rail offers no Post to GitHub…`,
          left !== null,
          left ?? { post: await posts.count(), railEntry: await railEntry.count() },
        );
      }
    },
  },
};
