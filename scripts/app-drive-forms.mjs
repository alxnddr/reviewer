import { appendFileSync, mkdirSync, readdirSync, utimesSync } from "node:fs";
import { join } from "node:path";
import { DRAFT, emitReview, START_PAGE_MARK, until } from "./app-drive-lib.mjs";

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

const EDITED_LINE = "Edited since rvw wrote it: its files are not the ones rvw checked.";

const KINDS = ["folder", "zip"];
const SUFFIX = { folder: ".reviewer", zip: ".reviewer.zip" };

function formsRvwHome(fixtures) {
  return join(fixtures.scratch, "forms-rvw-home");
}

function formsReviews(fixtures) {
  const reviews = join(formsRvwHome(fixtures), "reviews");
  const same = Object.fromEntries(
    KINDS.map((kind) => [kind, join(reviews, `same${SUFFIX[kind]}`)]),
  );
  return { reviews, same, edited: join(reviews, "edited.reviewer") };
}

function overviewColumn(page, title) {
  return page.locator("h1", { hasText: title }).first().locator("xpath=..").innerText();
}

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
        emitReview({ scratch: fixtures.scratch, rvwHome: home, repo: fixtures.repo }, FORMS_DRAFT, [
          "--out",
          same[kind],
        ]);
      }
      emitReview({ scratch: fixtures.scratch, rvwHome: home, repo: fixtures.repo }, EDITED_DRAFT, [
        "--out",
        edited,
      ]);
      const findings = join(edited, "findings");
      const finding = readdirSync(findings).find((name) => /^\d{3}-[a-z0-9-]+\.md$/u.test(name));
      appendFileSync(join(findings, finding), "\nAdded by hand after rvw sealed it.\n");
      const at = (minutes) => new Date(Date.now() - minutes * 60_000);
      utimesSync(same.zip, at(20), at(20));
    },
    rvwHome: formsRvwHome,
    settings: () => ({}),
    run: async (run) => {
      const { same, edited } = formsReviews(run.fixtures);
      const title = FORMS_DRAFT.overview.title;
      const { page } = run;
      await page.getByText(START_PAGE_MARK).first().waitFor();
      const rows = await until(async () => {
        const sameRows = await page.getByRole("button", { name: new RegExp(title, "u") }).count();
        const editedRows = await page
          .getByRole("button", { name: new RegExp(EDITED_TITLE, "u") })
          .count();
        return sameRows === 2 && editedRows === 1 ? { sameRows, editedRows } : null;
      });
      run.observe("recentRows", rows);
      run.check(
        "Recent Reviews lists the folder, the zip and the edited folder, each readable",
        rows !== null,
        rows,
      );
      await run.shot("recent");

      const seen = {};
      for (const kind of KINDS) {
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
        "the zip's overview reads exactly as the folder's",
        seen.zip.overview === seen.folder.overview,
        { folder: seen.folder.overview, zip: seen.zip.overview },
      );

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
};
