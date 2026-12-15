import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FIXTURE_GIT_ENV, PR, ROOT, auditGhCalls, git, makeRepo, until } from "./app-drive-lib.mjs";
import { postingTable } from "./app-drive-github.mjs";

const RVW = join(ROOT, "dist", "rvw.js");

const TITLE = "Retry the widget fetch";
const VERDICT = "caution";
const VERDICT_WORD = "Caution";
const BECAUSE = "One finding should be fixed first: every error is retried, a `404` included.";
const ABOUT =
  "The widget fetch goes through `withRetry`, which tries three times before it gives up.";
const BODY =
  "The fetch now goes through `withRetry`.\n\nRead the helper first, then its one caller.\n";

const shown = (key) => key.replaceAll("`", "");

const BLOCKING = {
  place: "retry.ts:6",
  severity: "blocking",
  tag: "bug",
  body: "**Every error is retried, a 404 included.**\n\nOnly a network failure is worth another try; a 404 is a 404 the third time too.\n",
  claim: "Every error is retried, a 404 included.",
  evidence:
    "$ curl -i localhost:8080/widgets/missing\nHTTP/1.1 404 Not Found\n(three requests in the server log)\n",
  postable: "A 404 is retried three times here. Could this retry only network failures?\n",
  code: "if (attempt >= tries) throw error;",
};
const FINDINGS = [
  BLOCKING,
  {
    place: "retry.ts:2",
    severity: "important",
    body: "The tries run back to back, with no pause between them.\n",
  },
  {
    place: "widget.ts:4",
    severity: "minor",
    body: "Three is a magic number; a named constant would say why three.\n",
  },
  {
    place: "widget.ts:1",
    severity: null,
    body: "The import names `./retry` without its extension, as the rest of the package does.\n",
  },
];

const GROUPS = ["Blocking", "Important", "Minor", "Not ranked"];
const COUNTS = ["1 blocking", "1 important", "1 minor", "1 not ranked"];

const POST_LABEL = `Post to ${PR.owner}/${PR.repo}#${PR.number} as a pending draft`;
const PENDING = "Pending on GitHub";

function rvw(cwd, rvwHome, args, input = "") {
  const home = join(rvwHome, "home");
  mkdirSync(home, { recursive: true });
  const result = spawnSync(process.execPath, [RVW, ...args], {
    cwd,
    input,
    env: { ...FIXTURE_GIT_ENV, HOME: home, RVW_HOME: rvwHome },
    encoding: "utf8",
  });
  if (result.status !== 0) {
    throw new Error(`rvw ${args.join(" ")} exited ${result.status}: ${result.stderr}`);
  }
  return result.stdout;
}

function writeReview({ repo, rvwHome, name, findings, pr }) {
  const scratchFiles = join(rvwHome, `${name}-texts`);
  mkdirSync(scratchFiles, { recursive: true });
  rvw(repo.path, rvwHome, [
    "init",
    "--base",
    "main",
    "--head",
    "feature",
    ...(pr === null ? [] : ["--pr", pr]),
  ]);
  for (const [index, finding] of findings.entries()) {
    const args = ["add", "finding", finding.place];
    if (finding.severity !== null) {
      args.push("-s", finding.severity);
    }
    if (finding.tag !== undefined) {
      args.push("-t", finding.tag);
    }
    for (const sibling of ["evidence", "postable"]) {
      if (finding[sibling] !== undefined) {
        const file = join(scratchFiles, `${index}.${sibling}.md`);
        writeFileSync(file, finding[sibling]);
        args.push(`--${sibling}`, file);
      }
    }
    rvw(repo.path, rvwHome, args, finding.body);
  }
  rvw(repo.path, rvwHome, ["add", "layer", "The retry", "retry.ts", "--summary", "The helper."]);
  rvw(repo.path, rvwHome, ["add", "layer", "The caller", "widget.ts", "--summary", "Its caller."]);
  rvw(
    repo.path,
    rvwHome,
    [
      "add",
      "overview",
      "--title",
      TITLE,
      "--verdict",
      VERDICT,
      "--because",
      BECAUSE,
      "--about",
      ABOUT,
    ],
    BODY,
  );
  const out = join(rvwHome, "reviews", `${name}.reviewer`);
  const written = JSON.parse(
    rvw(repo.path, rvwHome, ["emit", "--no-open", "--json", "--out", out]),
  );
  if (written.out !== out) {
    throw new Error(`rvw emit wrote somewhere unexpected: ${JSON.stringify(written)}`);
  }
  return out;
}

function summaryFixture(fixtures) {
  const kept = fixtures.shared.get("summary");
  if (kept !== undefined) {
    return kept;
  }
  if (!existsSync(RVW)) {
    throw new Error(`no built rvw at ${RVW}: run bun run build:cli first`);
  }
  const rvwHome = join(fixtures.scratch, "summary-rvw-home");
  mkdirSync(join(rvwHome, "reviews"), { recursive: true });
  const local = makeRepo(join(fixtures.scratch, "summary-widget"));
  const pullRepo = makeRepo(join(fixtures.scratch, "summary-pull"));
  const made = {
    rvwHome,
    local: writeReview({ repo: local, rvwHome, name: "local", findings: FINDINGS, pr: null }),
    pull: writeReview({
      repo: pullRepo,
      rvwHome,
      name: "pull",
      findings: [BLOCKING],
      pr: `${PR.owner}/${PR.repo}#${PR.number}`,
    }),
    table: {
      repo: pullRepo,
      diff: `${git(pullRepo.path, "diff", "--no-color", "--no-ext-diff", `${pullRepo.base}...${pullRepo.head}`)}\n`,
    },
  };
  fixtures.shared.set("summary", made);
  return made;
}

function surface(page) {
  return page.evaluate(() => {
    const doc = document.querySelector("[data-doc-page]");
    if (doc instanceof HTMLElement) {
      return doc.dataset.docPage ?? "none";
    }
    return document.querySelector('[role="region"][aria-label="Diff"]') instanceof HTMLElement
      ? "diff"
      : "none";
  });
}

async function diffUp(page) {
  return (await surface(page)) === "diff";
}

function diffScrollTop(page) {
  return page.evaluate(() => {
    const region = document.querySelector('[role="region"][aria-label="Diff"]');
    return region instanceof HTMLElement ? region.scrollTop : null;
  });
}

function focusedRow(page) {
  return page.evaluate(
    () =>
      document.querySelector('[data-finding-row][aria-current="true"]')?.innerText.split("\n")[0] ??
      null,
  );
}

function groupOf(page, claim) {
  return page.evaluate((text) => {
    const header = [...document.querySelectorAll("[data-finding-row]")].find(
      (row) => row.innerText.split("\n")[0] === text,
    );
    return header?.closest("ul")?.parentElement?.querySelector("h3")?.innerText ?? null;
  }, claim);
}

async function diffWalk(page, claim) {
  return {
    stepper: (await page.getByRole("button", { name: "Stop navigating comments" }).count()) === 1,
    card: await diffCard(page, claim),
    scrollTop: await diffScrollTop(page),
  };
}

async function reaches(page, wanted) {
  return (await until(async () => ((await surface(page)) === wanted ? true : null), 5000)) === true;
}

function summaryHead(page) {
  return page.evaluate(() => {
    const doc = document.querySelector('[data-doc-page="summary"]');
    if (doc === null) {
      return null;
    }
    const verdict = doc.querySelector("[data-verdict-block]");
    const lead = [...doc.querySelectorAll("div")].find(
      (element) =>
        element.className.includes("leading-relaxed") && element.className.includes("text-base"),
    );
    return {
      title: doc.querySelector("h1")?.innerText ?? null,
      chip: verdict?.querySelector("[data-verdict-word]")?.innerText ?? null,
      counts: [...(verdict?.querySelector("[data-finding-counts]")?.children ?? [])].map(
        (item) => item.lastElementChild?.innerText ?? item.innerText,
      ),
      because: verdict?.querySelector("p")?.innerText ?? null,
      lead: lead?.innerText ?? null,
      groups: [...doc.querySelectorAll('section[aria-labelledby="summary-findings"] h3')].map(
        (heading) => heading.innerText,
      ),
      leftOut: document.getElementById("summary-left-out")?.innerText ?? null,
      scrollTop: doc.scrollTop,
    };
  });
}

function findingRow(page, claim) {
  const header = page.locator("[data-finding-row]", { hasText: claim });
  return { header, item: page.locator("li", { has: header }) };
}

function diffCard(page, claim) {
  return page.evaluate((text) => {
    const region = document.querySelector('[role="region"][aria-label="Diff"]');
    if (region === null) {
      return null;
    }
    const cards = [...region.querySelectorAll("div")].filter(
      (element) =>
        element.className.includes("rounded") &&
        element.className.includes("border") &&
        element.innerText.includes(text) &&
        element.innerText.length < 2000,
    );
    const card = cards.at(-1) ?? null;
    if (card === null) {
      return { found: false };
    }
    const outer = cards.find((element) => element.className.includes("border-primary")) ?? card;
    const box = outer.getBoundingClientRect();
    return {
      found: true,
      text: outer.innerText,
      focused: outer.className.includes("border-primary"),
      onScreen: box.top >= 0 && box.bottom <= window.innerHeight,
    };
  }, claim);
}

function threadsAsked(standIn) {
  return auditGhCalls(standIn.calls())
    .filter((entry) => entry.kind === "graphql" && entry.document === "ADD_PENDING_THREAD")
    .map((entry) => `${entry.variables.path}:${entry.variables.line}`);
}

export const SUMMARY_SCENARIOS = {
  summary: {
    setup: (fixtures) => {
      summaryFixture(fixtures);
    },
    rvwHome: (fixtures) => summaryFixture(fixtures).rvwHome,
    standIn: (fixtures) => postingTable(summaryFixture(fixtures).table),
    settings: () => ({}),
    argv: (fixtures) => [summaryFixture(fixtures).local],
    run: async (run) => {
      const made = summaryFixture(run.fixtures);
      run.observe("reviews", { local: made.local, pull: made.pull });
      let page = run.page;

      const opened = await reaches(page, "summary");
      run.check("the review rvw wrote opens on the Summary", opened, await surface(page));
      await page.locator("[data-finding-row]").first().waitFor();
      const head = await summaryHead(page);
      run.observe("head", head);
      run.check("the title is the one rvw add overview wrote", head?.title === TITLE, head?.title);
      run.check("the verdict is the one written", head?.chip === VERDICT_WORD, head?.chip);
      run.check(
        "the because is in the verdict block, as written",
        head?.because === shown(BECAUSE),
        head?.because,
      );
      run.check(
        "the about is the lead, as written, and nothing follows it",
        head?.lead === shown(ABOUT),
        head?.lead,
      );
      run.check(
        "the counts are one per severity and one not ranked",
        JSON.stringify(head?.counts) === JSON.stringify(COUNTS),
        head?.counts,
      );
      run.check(
        "the findings are under Blocking, Important, Minor and Not ranked",
        JSON.stringify(head?.groups) === JSON.stringify(GROUPS),
        head?.groups,
      );
      run.check(
        "no left-out line names because or about",
        head?.leftOut === null || !/because|about/u.test(head.leftOut),
        head?.leftOut,
      );
      await run.shot("opened");

      const row = findingRow(page, BLOCKING.claim);
      await row.header.click();
      const lines = await until(async () => {
        const text = await row.item.evaluate((item) => {
          const host = item.querySelector("figure diffs-container");
          return host?.shadowRoot?.textContent ?? null;
        });
        return text !== null && text.includes(BLOCKING.code) ? text : null;
      });
      run.check(
        `the blocking row opens and shows ${BLOCKING.place}, its own line`,
        lines !== null,
        (await row.header.getAttribute("aria-expanded")) ?? null,
      );

      await row.item.getByRole("button", { name: "Discard", exact: true }).click();
      const marked = await until(async () =>
        (await row.header.innerText()).includes("Discarded") ? true : null,
      );
      run.check(
        "the row reads Discarded once discarded",
        marked === true,
        await row.header.innerText(),
      );
      const markedGroup = await groupOf(page, BLOCKING.claim);
      run.check(
        "the discarded row sinks under Discarded",
        markedGroup === "Discarded",
        markedGroup,
      );
      const nextRow = findingRow(page, FINDINGS[1].body.trim());
      if ((await nextRow.header.getAttribute("aria-expanded")) === "true") {
        await nextRow.header.click();
      }
      if ((await row.header.getAttribute("aria-expanded")) !== "true") {
        await row.header.click();
      }
      await run.shot("row-open-marked");

      const door = row.item.locator("figure").getByRole("button", { name: "Open in diff" });
      await door.evaluate((button) => {
        const doc = button.closest("[data-doc-page]");
        doc.scrollTop += button.getBoundingClientRect().top - 120;
      });
      await page.waitForTimeout(300);
      const left = await summaryHead(page);
      run.check(
        "the Summary is scrolled off its top before Open in diff",
        left?.scrollTop > 0,
        left?.scrollTop,
      );
      await door.click();
      const landed = await until(async () => {
        const card = await diffCard(page, BLOCKING.claim);
        return card?.found === true && card.focused && card.onScreen ? card : null;
      });
      run.observe("cardAfterOpenInDiff", landed ?? (await diffCard(page, BLOCKING.claim)));
      run.check(
        "Open in diff lands on the finding's card, focused and on screen",
        landed !== null && (await surface(page)) === "diff",
        landed ?? (await diffCard(page, BLOCKING.claim)),
      );
      run.check(
        "the discard made on the row is on the diff's card",
        landed?.text.includes("Discarded") === true,
        landed?.text ?? null,
      );
      await run.shot("open-in-diff");

      await page.getByRole("button", { name: "Back", exact: true }).click();
      const back = await reaches(page, "summary");
      await page.waitForTimeout(400);
      const returned = await summaryHead(page);
      const stillOpen = await row.header.getAttribute("aria-expanded");
      run.observe("backTo", { left: left?.scrollTop, returned: returned?.scrollTop, stillOpen });
      run.check(
        "Back returns to the Summary at the pixel it was left at, the row still open",
        back && returned?.scrollTop === left?.scrollTop && stillOpen === "true",
        { left: left?.scrollTop, returned: returned?.scrollTop, stillOpen },
      );
      await run.shot("back");

      const NOTE = "A 404 retry is cheap here; not worth the churn.";
      await row.item.getByRole("button", { name: "Add note…", exact: true }).focus();
      await page.keyboard.press("Enter");
      const editorFocused = await until(async () =>
        (await page.evaluate(
          () => document.activeElement?.getAttribute("aria-label") === "Note for the agent",
        ))
          ? true
          : null,
      );
      await page.keyboard.type(NOTE);
      await page.keyboard.press("Meta+Enter");
      const noteShown = await until(async () =>
        (await row.item.innerText()).includes(NOTE) &&
        (await page.getByRole("textbox", { name: "Note for the agent" }).count()) === 0
          ? true
          : null,
      );
      const openAfterNote = await row.header.getAttribute("aria-expanded");
      const noteGroup = await groupOf(page, BLOCKING.claim);
      run.observe("noteOnDiscarded", { editorFocused, noteShown, openAfterNote, noteGroup });
      run.check(
        "a note saved through Add note… shows on the open discarded finding, which stays open in Discarded",
        editorFocused === true &&
          noteShown === true &&
          openAfterNote === "true" &&
          noteGroup === "Discarded",
        { editorFocused, noteShown, openAfterNote, noteGroup },
      );
      await run.shot("note-on-discarded");

      await row.header.focus();
      const openBeforeTree = await row.header.getAttribute("aria-expanded");
      const treeRow = page.locator('button[aria-label="widget.ts"]');
      await treeRow.focus();
      await page.keyboard.press("Enter");
      const fileOpened = await until(async () => ((await diffUp(page)) ? true : null), 5000);
      const selectedAfterTree = await treeRow.getAttribute("aria-selected");
      await run.shot("enter-on-tree-row");
      const diffLeftAt = await diffScrollTop(page);
      if (fileOpened === true) {
        await page.keyboard.press("o");
        await reaches(page, "summary");
      }
      const openAfterTree = await row.header
        .getAttribute("aria-expanded", { timeout: 5000 })
        .catch(() => null);
      run.observe("enterOnTreeRow", {
        fileOpened,
        selectedAfterTree,
        openBeforeTree,
        openAfterTree,
      });
      run.check(
        "⏎ on a file-tree row opens that file in the diff, and the Summary's focused row is untouched",
        fileOpened === true && selectedAfterTree === "true" && openAfterTree === openBeforeTree,
        { fileOpened, selectedAfterTree, openBeforeTree, openAfterTree },
      );

      const IMPORTANT = FINDINGS[1].body.trim();
      const MINOR = FINDINGS[2].body.trim();
      const UNRANKED = shown(FINDINGS[3].body.trim());
      await page.evaluate(() => {
        if (document.activeElement instanceof HTMLElement) {
          document.activeElement.blur();
        }
      });
      const keyed = { start: await focusedRow(page), walk: [] };
      for (const key of ["n", "n", "n", "n", "p", "p", "p"]) {
        await page.keyboard.press(key);
        keyed.walk.push(await focusedRow(page));
      }
      const important = findingRow(page, IMPORTANT);
      keyed.openBefore = await important.header.getAttribute("aria-expanded");
      await page.keyboard.press("Enter");
      keyed.afterEnter = await until(async () => {
        const open = await important.header.getAttribute("aria-expanded");
        return open === "true" ? open : null;
      }, 3000);
      await run.shot("keys-n-enter");
      await page.keyboard.press("Enter");
      keyed.afterSecondEnter = await until(async () => {
        const open = await important.header.getAttribute("aria-expanded");
        return open === "false" ? open : null;
      }, 3000);
      run.observe("summaryKeys", keyed);
      run.check(
        "n and p move the Summary's focused row down and up its order, Discarded last",
        keyed.start === null &&
          JSON.stringify(keyed.walk) ===
            JSON.stringify([
              IMPORTANT,
              MINOR,
              UNRANKED,
              BLOCKING.claim,
              UNRANKED,
              MINOR,
              IMPORTANT,
            ]),
        keyed,
      );
      run.check(
        "⏎ opens the focused row and a second ⏎ shuts it",
        keyed.openBefore === "false" &&
          keyed.afterEnter === "true" &&
          keyed.afterSecondEnter === "false",
        keyed,
      );

      const minor = findingRow(page, MINOR);
      const unranked = findingRow(page, UNRANKED);
      const triage = {};
      await minor.header.click();
      await minor.item.getByRole("button", { name: "Discard", exact: true }).click();
      triage.afterDiscard = await until(async () => {
        const seen = {
          group: await groupOf(page, MINOR),
          focused: await focusedRow(page),
          nextOpen: await unranked.header.getAttribute("aria-expanded"),
        };
        return seen.group === "Discarded" ? seen : null;
      });
      run.check(
        "Discard at an open row's foot sends it to Discarded and opens the next kept row",
        triage.afterDiscard?.focused === UNRANKED && triage.afterDiscard.nextOpen === "true",
        triage,
      );
      await unranked.header.click();
      await important.header.focus();
      await page.keyboard.press("Enter");
      triage.importantOpen = await until(async () =>
        (await important.header.getAttribute("aria-expanded")) === "true" ? true : null,
      );
      await important.item.getByRole("button", { name: "Add note…", exact: true }).click();
      await page
        .getByRole("textbox", { name: "Note for the agent" })
        .fill("The pause is upstream.");
      await important.item.getByRole("button", { name: "Discard with note", exact: true }).click();
      triage.afterNote = await until(async () => {
        const seen = {
          group: await groupOf(page, IMPORTANT),
          focused: await focusedRow(page),
          importantOpen: await important.header.getAttribute("aria-expanded"),
          nextOpen: await unranked.header.getAttribute("aria-expanded"),
        };
        return seen.group === "Discarded" ? seen : null;
      }, 3000);
      triage.counts = (await summaryHead(page))?.counts;
      run.check(
        "Discard with note on a kept row discards it, the next kept row taking focus and openness",
        triage.importantOpen === true &&
          triage.afterNote?.focused === UNRANKED &&
          triage.afterNote.importantOpen === "false" &&
          triage.afterNote.nextOpen === "true",
        triage,
      );
      run.check(
        "the verdict still counts every finding",
        JSON.stringify(triage.counts) === JSON.stringify(COUNTS),
        triage.counts,
      );
      await run.shot("triage-discarded");
      const triagePage = page;
      for (const [target, claim, wanted] of [
        [important, IMPORTANT, "Important"],
        [minor, MINOR, "Minor"],
      ]) {
        if ((await target.header.getAttribute("aria-expanded")) !== "true") {
          await target.header.click();
        }
        await target.item.getByRole("button", { name: "Restore", exact: true }).click();
        triage[`restored-${wanted}`] = await until(async () =>
          (await groupOf(triagePage, claim)) === wanted ? wanted : null,
        );
        if ((await target.header.getAttribute("aria-expanded")) === "true") {
          await target.header.click();
        }
      }
      run.observe("triage", triage);
      run.check(
        "Restore on a discarded row returns it to its group",
        triage["restored-Important"] === "Important" && triage["restored-Minor"] === "Minor",
        triage,
      );

      try {
        await page.keyboard.press("o");
        await reaches(page, "diff");
        await page.waitForTimeout(600);
        const fromSummary = await diffWalk(page, IMPORTANT);
        await run.shot("o-from-focused-row");
        await page.keyboard.press("o");
        await reaches(page, "summary");
        await page.keyboard.press("Shift+O");
        await reaches(page, "guide");
        await page.keyboard.press("Shift+O");
        await reaches(page, "diff");
        const comments = page.getByRole("button", { name: /of 4 open/u });
        if ((await comments.getAttribute("aria-expanded")) === "false") {
          await comments.click();
        }
        await page
          .getByRole("button", { name: new RegExp(IMPORTANT.slice(0, 24), "u") })
          .first()
          .click();
        await page.waitForTimeout(600);
        const railFocused = await diffWalk(page, IMPORTANT);
        await page.evaluate(() => {
          const region = document.querySelector('[role="region"][aria-label="Diff"]');
          region.scrollTop = region.scrollHeight;
        });
        await page.waitForTimeout(400);
        const railScrolledAway = await diffWalk(page, IMPORTANT);
        await run.shot("rail-focused-scrolled-away");
        run.observe("oHypothesis", { diffLeftAt, fromSummary, railFocused, railScrolledAway });
        await page.keyboard.press("o");
        await reaches(page, "summary");
      } catch (error) {
        run.observe("oHypothesis", { error: String(error) });
      }

      const walk = [];
      for (const [key, wanted] of [
        ["Shift+O", "guide"],
        ["Shift+O", "diff"],
        ["o", "summary"],
        ["o", "diff"],
        ["o", "summary"],
      ]) {
        await page.keyboard.press(key);
        walk.push({ key, wanted, reached: await reaches(page, wanted) });
      }
      run.observe("keys", walk);
      run.check(
        "⇧O goes to the Guide and back to the diff, o to the Summary and back",
        walk.every((step) => step.reached),
        walk,
      );

      await run.relaunch();
      page = run.page;
      const relaunched = await reaches(page, "summary");
      await page.locator("[data-finding-row]").first().waitFor();
      run.check(
        "the app quit and started again opens the review on its Summary",
        relaunched && (await summaryHead(page))?.title === TITLE,
        await surface(page),
      );
      await run.shot("relaunched");

      await run.relaunch({ argv: [made.pull] });
      page = run.page;
      await page.locator('section[aria-label^="Pull request "]').first().waitFor();
      const pullRow = findingRow(page, BLOCKING.claim);
      await pullRow.header.click();
      const post = pullRow.item.getByRole("button", { name: POST_LABEL, exact: true });
      const offered = await until(async () => ((await post.count()) === 1 ? true : null));
      run.check("the row's text for the author offers Post", offered === true, await post.count());
      await run.shot("pull-row-open");
      await post.click();
      const pending = await until(async () =>
        (await pullRow.header.innerText()).includes(PENDING) ? true : null,
      );
      const threads = threadsAsked(run.standIn);
      run.observe("threads", threads);
      run.check(
        "Post on the row makes one pending draft, the finding's own thread",
        JSON.stringify(threads) === JSON.stringify([BLOCKING.place]),
        threads,
      );
      run.check(`the row reads ${PENDING}`, pending === true, await pullRow.header.innerText());
      await run.shot("pull-row-posted");
      await page.keyboard.press("o");
      await reaches(page, "diff");
      const card = await until(async () => {
        const seen = await diffCard(page, BLOCKING.claim);
        return seen?.found === true && seen.text.includes(PENDING) ? seen : null;
      });
      run.check(
        `the diff's card reads ${PENDING} too, as after its own Post`,
        card !== null,
        card ?? (await diffCard(page, BLOCKING.claim)),
      );
      await run.shot("pull-card");
    },
  },
};
