import { spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync, readdirSync, utimesSync } from "node:fs";
import { join } from "node:path";
import { DRAFT, emitReview, ROOT, until } from "./app-drive-lib.mjs";

// The scenarios of a review's three forms — a `.reviewer` folder, its `.reviewer.zip`, and a
// `.reviewer.json` — driven in the built app by `app-drive.mjs`, whose header says how every
// launch is isolated (scratch HOME, userData and RVW_HOME; no gh; nothing reaches GitHub).
//
//   review-forms  the same review emitted by the real CLI as JSON, as a folder and as a zip, into
//                 one scratch reviews directory, beside a fourth (a folder edited after rvw
//                 sealed it): the start screen lists all four; each of the three is opened the
//                 way `rvw open` opens one, on the app's argv (the folder with the slash a
//                 shell's tab completion leaves), and draws the same overview, the same chapters
//                 and the same comments; the edited folder, opened from its Recent Reviews row,
//                 says on its overview that it was edited since rvw wrote it, and the three that
//                 were not edited do not.
//   review-zip-time  how long main is held by the largest zip the reader accepts (10,000 entries,
//                 about 32 MiB inflated): the renderer asks main to open it over the drop's own
//                 channel, and 50 ms later asks for the settings, which main answers at once
//                 unless it is still reading. Both waits are reported (`zipOpenMs`,
//                 `settingsMs`) and the number is what `main/review/guard.ts` states.

/** The review all three forms hold: two chapters and two comments, so a count that differs
 * between forms has room to show. No `postable`, so nothing sends the app to GitHub. */
const FORMS_DRAFT = {
  ...DRAFT,
  comments: [
    ...DRAFT.comments,
    {
      file: "widget.ts",
      side: "additions",
      startLine: 2,
      endLine: 2,
      body: "The caller ignores what withRetry gives up with.",
    },
  ],
  layers: [
    {
      label: "The retry",
      summary: "The helper.",
      ranges: [{ file: "retry.ts", side: "additions", startLine: 1, endLine: 9 }],
    },
    {
      label: "The caller",
      summary: "Its one caller.",
      ranges: [{ file: "widget.ts", side: "additions", startLine: 1, endLine: 4 }],
    },
  ],
};

const EDITED_TITLE = "Edited after rvw sealed it";
const EDITED_DRAFT = { ...FORMS_DRAFT, overview: { ...FORMS_DRAFT.overview, title: EDITED_TITLE } };

/** The line `components/LeftOutLine.tsx`'s `EditedSinceLine` draws, as `lib/left-out.ts` words it. */
const EDITED_LINE = "Edited since rvw wrote it: its files are not the ones rvw checked.";

const KINDS = ["json", "folder", "zip"];
const SUFFIX = { json: ".reviewer.json", folder: ".reviewer", zip: ".reviewer.zip" };

function formsRvwHome(fixtures) {
  return join(fixtures.scratch, "forms-rvw-home");
}

/** Every review this scenario emits, by name, built once. */
function formsReviews(fixtures) {
  const reviews = join(formsRvwHome(fixtures), "reviews");
  const same = Object.fromEntries(
    KINDS.map((kind) => [kind, join(reviews, `same${SUFFIX[kind]}`)]),
  );
  return { reviews, same, edited: join(reviews, "edited.reviewer") };
}

/** The Guide's column as text: the title, the stat row, the body and every chapter, with
 * each chapter's file and comment counts. Not the window's text, which holds the tab strip (one
 * tab more per launch, the earlier ones restored) and the rail's comment rows, whose
 * "Outdated" reads whatever the diff has loaded by then. */
function overviewColumn(page, title) {
  return page.locator("h1", { hasText: title }).first().locator("xpath=..").innerText();
}

/** What the active review draws, read off the page: the diff's comments once every chapter is
 * in view, then the Guide's chapters and column once the diff has loaded, so the counts are
 * settled. A review opens on its Summary, whose Review the diff is the way in, and `⇧O` is the
 * Guide from there. */
async function drawn(page, title) {
  await page.getByText(title, { exact: true }).first().waitFor();
  const edited = await page.locator("#summary-edited-since, #rail-edited-since").count();
  await page.getByRole("button", { name: "Review the diff" }).click();
  await page.getByRole("button", { name: "View all" }).first().click();
  const comments = await until(async () => {
    const shown = await Promise.all(
      FORMS_DRAFT.comments.map(async (comment) => (await page.getByText(comment.body).count()) > 0),
    );
    return shown.every(Boolean) ? shown : null;
  });
  await page.keyboard.press("Shift+O");
  await page.locator('[data-doc-page="guide"]').waitFor();
  // Read on the Guide, which draws each chapter as a section: on the Summary a label can match
  // a finding's claim ("The caller ignores …") while the rail's rows are still to come.
  const chapters = await Promise.all(
    FORMS_DRAFT.layers.map(
      async (layer) =>
        (await page.locator('[data-doc-page="guide"]').getByText(layer.label).count()) > 0,
    ),
  );
  const overview = await overviewColumn(page, title);
  return { overview, chapters, comments, edited };
}

export const FORM_SCENARIOS = {
  "review-forms": {
    setup: (fixtures) => {
      const { reviews, same, edited } = formsReviews(fixtures);
      mkdirSync(reviews, { recursive: true });
      const home = formsRvwHome(fixtures);
      for (const kind of KINDS) {
        emitReview(fixtures.scratch, home, fixtures.repo, FORMS_DRAFT, ["--out", same[kind]]);
      }
      emitReview(fixtures.scratch, home, fixtures.repo, EDITED_DRAFT, ["--out", edited]);
      // An edit after the seal, the way a person makes one: a line added to a finding in place.
      const findings = join(edited, "findings");
      const finding = readdirSync(findings).find((name) => /^\d{3}-[a-z0-9-]+\.md$/u.test(name));
      appendFileSync(join(findings, finding), "\nAdded by hand after rvw sealed it.\n");
      // Recent Reviews lists newest first: the edited folder on top, then folder, zip, JSON.
      const at = (minutes) => new Date(Date.now() - minutes * 60_000);
      utimesSync(same.json, at(30), at(30));
      utimesSync(same.zip, at(20), at(20));
    },
    rvwHome: formsRvwHome,
    settings: () => ({ ghPath: "" }),
    run: async (run) => {
      const { same, edited } = formsReviews(run.fixtures);
      const title = FORMS_DRAFT.overview.title;
      const { page } = run;
      await page.getByText("No review to read?").first().waitFor();
      const rows = await until(async () => {
        const sameRows = await page.getByRole("button", { name: new RegExp(title, "u") }).count();
        const editedRows = await page
          .getByRole("button", { name: new RegExp(EDITED_TITLE, "u") })
          .count();
        return sameRows === 3 && editedRows === 1 ? { sameRows, editedRows } : null;
      });
      run.observe("recentRows", rows);
      run.check(
        "Recent Reviews lists the JSON, the folder, the zip and the edited folder, each readable",
        rows !== null,
        rows,
      );
      await run.shot("recent");

      const seen = {};
      for (const kind of KINDS) {
        // `rvw open` hands the app the review's absolute path on argv; a folder typed in a shell
        // often carries the slash tab completion adds.
        const arg = kind === "folder" ? `${same[kind]}/` : same[kind];
        await run.relaunch({ argv: [arg] });
        seen[kind] = await drawn(run.page, title);
        run.check(
          `the ${kind} review draws both chapters and both comments`,
          seen[kind].chapters.every(Boolean) && seen[kind].comments !== null,
          { chapters: seen[kind].chapters, comments: seen[kind].comments },
        );
        run.check(
          `the ${kind} review, not edited, says nothing about edits`,
          seen[kind].edited === 0,
          seen[kind].edited,
        );
        await run.shot(`overview-${kind}`);
      }
      run.observe(
        "overviewText",
        Object.fromEntries(KINDS.map((kind) => [kind, seen[kind].overview])),
      );
      run.check(
        "the folder's and the zip's overview read exactly as the JSON's",
        seen.folder.overview === seen.json.overview && seen.zip.overview === seen.json.overview,
        KINDS.filter((kind) => seen[kind].overview !== seen.json.overview),
      );

      // The edited folder, from its Recent Reviews row: the start screen is a new tab away.
      await run.page.getByRole("button", { name: "New tab", exact: true }).click();
      await run.page
        .getByRole("button", { name: new RegExp(EDITED_TITLE, "u") })
        .first()
        .click();
      const line = await until(async () => {
        const found = run.page.locator("#summary-edited-since");
        return (await found.count()) > 0 ? (await found.innerText()).trim() : null;
      });
      run.observe("editedLine", line);
      run.observe("editedPath", edited);
      run.check(
        "the folder edited after rvw sealed it opens, and its Summary says so",
        line === EDITED_LINE,
        line,
      );
      await run.shot("edited");
    },
  },

  "review-zip-time": {
    setup: (fixtures) => {
      // Written by the shared writer, as `rvw emit --zip` writes one: 9,998 findings files plus
      // the two directory entries. The files are not a review, so the open fails once every
      // entry is read and checked, which is the cost being measured.
      const zip = join(fixtures.scratch, "big", "big.reviewer.zip");
      mkdirSync(join(fixtures.scratch, "big"), { recursive: true });
      const made = spawnSync(
        "bun",
        [
          "-e",
          `const { writeReviewZip } = await import(${JSON.stringify(join(ROOT, "src/shared/node/review-store/write.ts"))});
           const { createHash } = await import("node:crypto");
           const files = new Map();
           for (let i = 0; i < 9998; i += 1) {
             let out = ""; let h = String(i);
             while (out.length < 3300) { h = createHash("sha256").update(h).digest("hex"); out += h + "\\n"; }
             files.set("findings/" + String(i).padStart(4, "0") + "-f.md", new TextEncoder().encode(out.slice(0, 3300)));
           }
           const written = await writeReviewZip(process.argv[1], files);
           if (!written.ok) { console.error(JSON.stringify(written)); process.exit(1); }`,
          zip,
        ],
        { encoding: "utf8" },
      );
      if (made.status !== 0) {
        throw new Error(`could not write the big zip: ${made.stderr}`);
      }
    },
    rvwHome: formsRvwHome,
    settings: () => ({ ghPath: "" }),
    run: async (run) => {
      const zip = join(run.fixtures.scratch, "big", "big.reviewer.zip");
      await run.page.getByText("No review to read?").first().waitFor();
      const runs = [];
      for (let i = 0; i < 3; i += 1) {
        runs.push(
          await run.page.evaluate(async (path) => {
            const started = performance.now();
            const opening = window.reviewer
              .openReviewByPath({ path })
              .then((answer) => ({ ms: performance.now() - started, answer }));
            await new Promise((resolve) => {
              setTimeout(resolve, 50);
            });
            const asked = performance.now();
            await window.reviewer.getSettings();
            const settingsMs = performance.now() - asked;
            const { ms, answer } = await opening;
            return {
              zipOpenMs: Math.round(ms),
              settingsMs: Math.round(settingsMs),
              answer: answer.ok ? "opened" : answer.failure.code,
            };
          }, zip),
        );
      }
      run.observe("zipTimes", runs);
      run.check(
        "main reads the 10,000-entry zip to its answer (the files are not a review)",
        runs.every((entry) => entry.answer === "invalidContent"),
        runs,
      );
    },
  },
};
