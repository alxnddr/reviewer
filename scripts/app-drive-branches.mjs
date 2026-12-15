import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  FIXTURE_GIT_ENV,
  PR,
  PR_ENDPOINT,
  QUEUE_KEY,
  ROOT,
  START_PAGE_MARK,
  clickMenu,
  focusWindow,
  jsonAnswer,
  pullRequestJson,
  queueAnswer,
  queueNode,
  signedInTable,
  until,
} from "./app-drive-lib.mjs";
import { closeTabFromMenu, queueSection } from "./app-drive-github.mjs";

// The reader's own branches (`src/main/local-branches/`), driven in the built app by
// `app-drive.mjs`, whose header has the rules every launch keeps (scratch HOME, userData and
// RVW_HOME; the stand-in gh; nothing reaches GitHub; never on screen).
//
//   branches-folders  Settings ▸ Branches: Add Folder… asks main's own folder dialog (replaced by a
//                     recorder, answered with a scratch projects folder), the folder is listed and
//                     kept in settings.json, its remove button takes it away, a cancelled dialog
//                     adds nothing. Then the start screen: "Your branches" in the right column,
//                     under Reviews, lists the two recent branches of the reader's own in a repo
//                     of that folder and none of: the default branch, a branch 60 days old, a
//                     branch merged into main, a branch whose tip someone else wrote. The left
//                     column is the pull requests (the stand-in's queue) and names no branch.
//   branches-command  With review-slow (the command rig's recorder, then a sleep) saved as the
//                     reader's command: Review on the branch checked out in the reader's checkout
//                     runs it there; Review on the branch checked out nowhere runs it in main's
//                     worktree at userData/worktrees/local/…, detached at the tip. The prompt names
//                     the branch, the base, the checkout and a history file that exists, and says
//                     no postable; the row reads as the agent working while the run is out. Then
//                     the built rvw writes a review in the reader's checkout and hands it to the
//                     app as `rvw emit` would (a second instance's argv): the row turns to Read,
//                     Read opens it. A commit more and a relaunch (the rescan): the row offers
//                     Re-review, whose run is a re-review since the reviewed tip, and whose history
//                     file lists the earlier review. A second rvw init there replaces the emitted
//                     draft and names that review.
//   branches-copy     No command: Review on the branch checked out nowhere copies the prompt (the
//                     clipboard holds it), the row says so and reads as the agent working.
//   branches-archive  At 800×500: a branch archived from its row's hover action and undone, then
//                     archived for good, the section's Archived entry opened, a relaunch that
//                     keeps it, Unarchive, and a new commit on the archived branch bringing it
//                     back on its own and out of the archive.
//   branches-paste    gh signed in, the queue holding another pull request: acme/widget#42's link
//                     pasted into the start search draws a row for it, with Review, from GitHub's
//                     answer about it, and not the queue's row.

const RVW = join(ROOT, "dist", "rvw.js");
const FIXTURE = join(ROOT, "src", "main", "agent-command", "fixture.ts");

const ME = "me@example.invalid";
const SOMEONE = "someone@example.invalid";
const DAY_MS = 24 * 60 * 60 * 1000;

/** The branches the scan must list, and those it must not. */
const HERE = "retry-backoff";
const AWAY = "cache-layer";
const EXCLUDED = ["old-spike", "merged-fix", "their-branch"];

/** The command: the rig's recorder, then a sleep, so the row is seen while the run is out. */
const SLOW = "review-slow";
const SLOW_S = 6;

// --- fixtures -----------------------------------------------------------------------------------

/** git with the commit's author and dates given, and none of the reader's config. */
function gitAs(cwd, { email = ME, ageDays = 0 } = {}, ...args) {
  const date = new Date(Date.now() - ageDays * DAY_MS).toISOString();
  const result = spawnSync("git", ["-c", "core.hooksPath=/dev/null", ...args], {
    cwd,
    encoding: "utf8",
    env: {
      ...FIXTURE_GIT_ENV,
      GIT_AUTHOR_EMAIL: email,
      GIT_COMMITTER_EMAIL: email,
      GIT_AUTHOR_DATE: date,
      GIT_COMMITTER_DATE: date,
    },
  });
  if (result.status !== 0) {
    throw new Error(`git ${args.join(" ")} exited ${result.status}: ${result.stderr}`);
  }
  return result.stdout.trim();
}

function commitFile(repo, file, text, who = {}) {
  writeFileSync(join(repo, file), text);
  gitAs(repo, who, "add", ".");
  gitAs(repo, who, "commit", "-q", "-m", `${file}: ${text.trim()}`);
  return gitAs(repo, who, "rev-parse", "HEAD");
}

/** `<scratch>/<name>/projects/shop`: main, two recent branches of the reader's own (one checked
 * out in the main working tree, one nowhere), and three the scan must leave out. */
function makeProjects(scratch, name) {
  const root = join(scratch, name);
  const projects = join(root, "projects");
  const repo = join(projects, "shop");
  mkdirSync(repo, { recursive: true });
  gitAs(repo, {}, "init", "-q", "-b", "main");
  gitAs(repo, {}, "config", "user.email", ME);
  commitFile(repo, "cart.ts", "export const cart = [];\n", { ageDays: 90 });

  gitAs(repo, {}, "checkout", "-q", "-b", "old-spike");
  commitFile(repo, "spike.ts", "export const spike = 1;\n", { ageDays: 60 });
  gitAs(repo, {}, "checkout", "-q", "main");
  gitAs(repo, {}, "checkout", "-q", "-b", "their-branch");
  commitFile(repo, "theirs.ts", "export const theirs = 1;\n", { email: SOMEONE, ageDays: 1 });
  gitAs(repo, {}, "checkout", "-q", "main");
  gitAs(repo, {}, "checkout", "-q", "-b", "merged-fix");
  const merged = commitFile(repo, "fix.ts", "export const fix = 1;\n", { ageDays: 2 });
  gitAs(repo, {}, "checkout", "-q", "main");
  gitAs(repo, {}, "merge", "-q", "--ff-only", merged);

  gitAs(repo, {}, "checkout", "-q", "-b", AWAY);
  commitFile(repo, "cache.ts", "export const cache = new Map();\n", { ageDays: 0.2 });
  const awayTip = commitFile(repo, "cache.ts", "export const cache = new Map<string, 1>();\n", {
    ageDays: 0.1,
  });
  gitAs(repo, {}, "checkout", "-q", "main");
  gitAs(repo, {}, "checkout", "-q", "-b", HERE);
  const hereTip = commitFile(repo, "retry.ts", "export const tries = 3;\n", { ageDays: 0.05 });
  return {
    root,
    projects: realpathSync(projects),
    repo: realpathSync(repo),
    hereTip,
    awayTip,
    userData: join(realpathSync(root), "userData"),
    rvwHome: join(realpathSync(root), "rvw-home"),
  };
}

function projectsOf(fixtures, key) {
  const kept = fixtures.shared.get(`branches:${key}`);
  if (kept !== undefined) {
    return kept;
  }
  const made = makeProjects(fixtures.scratch, `branches-${key}`);
  mkdirSync(join(made.rvwHome, "reviews"), { recursive: true });
  fixtures.shared.set(`branches:${key}`, made);
  return made;
}

/** The command rig's scratch machine, its login files in `appHome`, with `review-slow` beside
 * its recorder. */
async function installRig(fixtures, appHome, key) {
  const { createCommandRig } = await import(FIXTURE);
  const rig = createCommandRig();
  for (const name of [".zshenv", ".zprofile", ".zshrc", ".bash_profile", ".profile"]) {
    copyFileSync(join(rig.home, name), join(appHome, name));
  }
  const slow = join(rig.bin, SLOW);
  writeFileSync(slow, `#!/bin/sh\n'${join(rig.bin, "review-recorder")}' "$@"\nsleep ${SLOW_S}\n`);
  chmodSync(slow, 0o755);
  fixtures.shared.set(`rig:${key}`, rig);
  return rig;
}

function recordings(appHome) {
  const dir = join(appHome, "recorded");
  if (!existsSync(dir)) {
    return [];
  }
  return readdirSync(dir)
    .toSorted()
    .map((name) => JSON.parse(readFileSync(join(dir, name), "utf8")));
}

/** The built rvw in `cwd`, its reviews directory `rvwHome`, a scratch HOME. Answers the exit code,
 * stdout and stderr. */
function rvw(cwd, rvwHome, args, input = "") {
  const home = join(rvwHome, "home");
  mkdirSync(home, { recursive: true });
  const result = spawnSync(process.execPath, [RVW, ...args], {
    cwd,
    input,
    env: { ...FIXTURE_GIT_ENV, HOME: home, RVW_HOME: rvwHome },
    encoding: "utf8",
  });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

/** A review of `branch` written in `checkout` as the branch prompt asks: init, overview, emit. */
function writeBranchReview(run, checkout, rvwHome, branch, title) {
  const steps = [
    rvw(checkout, rvwHome, ["init", "--base", "main", "--head", branch, "--json"]),
    rvw(checkout, rvwHome, ["add", "overview", "--title", title], `The branch's ${title}.\n`),
    rvw(checkout, rvwHome, ["emit", "--no-open", "--json"]),
  ];
  run.observe(`rvw:${title}`, steps);
  const failed = steps.find((step) => step.status !== 0);
  if (failed !== undefined) {
    throw new Error(`rvw exited ${failed.status}: ${failed.stderr}`);
  }
  return JSON.parse(steps[2].stdout).out;
}

// --- the app ------------------------------------------------------------------------------------

/** Main's folder dialog replaced by a recorder: each call recorded, answered from `answers` in
 * order, else cancelled. Nothing is ever drawn. */
function recordFolderDialog(app, answers) {
  return app.evaluate(({ dialog }, queued) => {
    const rig = globalThis.rig;
    rig.openDialogs = [];
    rig.openAnswers = [...queued];
    dialog.showOpenDialog = (first, second) => {
      const options = second ?? first;
      rig.openDialogs.push({
        onWindow: second !== undefined,
        title: options.title ?? null,
        properties: options.properties ?? [],
      });
      return Promise.resolve(rig.openAnswers.shift() ?? { canceled: true, filePaths: [] });
    };
  }, answers);
}

function folderDialogs(app) {
  return app.evaluate(() => [...globalThis.rig.openDialogs]);
}

function settingsFile(run) {
  return JSON.parse(readFileSync(join(run.where.userData, "settings.json"), "utf8"));
}

function branchesSection(page) {
  return page.locator('section[aria-labelledby="branches-heading"]');
}

/** A branch's row: the two-line grid holding its name. */
function branchRow(page, name) {
  return branchesSection(page)
    .locator("div.grid")
    .filter({ has: page.getByText(name, { exact: true }) });
}

/** The row's text once `predicate` holds of it, or null. */
function rowWhen(page, name, predicate, timeoutMs = 30_000) {
  return until(async () => {
    const row = branchRow(page, name);
    if ((await row.count()) === 0) {
      return null;
    }
    const text = await row.first().innerText();
    return predicate(text) ? text : null;
  }, timeoutMs);
}

/** Which grid column of the start screen holds `selector`'s element (0 left, 1 right), the
 * column's text, and the element's top. */
function columnOf(page, selector) {
  return page.evaluate((sel) => {
    const element = document.querySelector(sel);
    if (element === null) {
      return null;
    }
    let column = element;
    while (column.parentElement !== null && !column.parentElement.className.includes("grid-cols")) {
      column = column.parentElement;
    }
    const grid = column.parentElement;
    return {
      index: grid === null ? null : [...grid.children].indexOf(column),
      text: column.innerText,
      top: element.getBoundingClientRect().top,
    };
  }, selector);
}

/** Settings opened from the menu on its Branches tab: the projects folders' section. */
async function openBranchesSettings(run) {
  run.observe("settingsOpened", await clickMenu(run.app, ["Reviewer", "Settings…"]));
  await run.page.getByRole("tab", { name: "Branches" }).click();
  const section = run.page.getByRole("tabpanel").locator('section[aria-label="Projects folders"]');
  await section.waitFor();
  return section;
}

async function closeSettings(page) {
  for (let press = 0; press < 3 && (await page.getByRole("dialog").count()) > 0; press += 1) {
    await page.keyboard.press("Escape");
    await page.waitForTimeout(300);
  }
}

/** The start screen with "Your branches" listing `names`, or null. */
function branchesListed(page, names, timeoutMs = 30_000) {
  return until(async () => {
    const section = branchesSection(page);
    if ((await section.count()) === 0) {
      return null;
    }
    const text = await section.innerText();
    return names.every((name) => text.includes(name)) ? text : null;
  }, timeoutMs);
}

/** A file under `dir` whose path ends in `suffix`, or null. */
function findUnder(dir, suffix) {
  if (!existsSync(dir)) {
    return null;
  }
  for (const entry of readdirSync(dir, { recursive: true })) {
    const path = join(dir, String(entry));
    if (path.endsWith(suffix)) {
      return path;
    }
  }
  return null;
}

/** What a branch's press handed the agent, checked: the prompt names the branch, the base, the
 * checkout and an existing history file, and asks for no postable. */
function checkPrompt(run, label, prompt, { branch, checkout, history }) {
  run.check(
    `${label}: the prompt names the branch, the base main and the checkout`,
    typeof prompt === "string" &&
      prompt.includes(`my branch ${branch} of shop against main`) &&
      prompt.includes(`in "${checkout}"`) &&
      prompt.includes(`rvw init --base main --head ${branch}`),
    prompt,
  );
  run.check(
    `${label}: the prompt names a history file that exists`,
    typeof history === "string" &&
      history !== "" &&
      prompt?.includes(`read "${history}"`) === true &&
      existsSync(history),
    { history, exists: typeof history === "string" && existsSync(history) },
  );
  run.check(
    `${label}: the prompt says to write no postable`,
    prompt?.includes("write no postable") === true,
    prompt,
  );
}

// --- the scenarios ------------------------------------------------------------------------------

const OTHER_PR = 7;

/** A stand-in gh signed in nowhere, first on the login shell's PATH, so main never finds a real
 * gh on this machine for a scenario that needs none. */
const signedOut = () => ({ ...signedInTable({}), auth: { hosts: {} } });

export const BRANCH_SCENARIOS = {
  "branches-folders": {
    setup: (fixtures) => {
      projectsOf(fixtures, "folders");
    },
    userData: (fixtures) => projectsOf(fixtures, "folders").userData,
    rvwHome: (fixtures) => projectsOf(fixtures, "folders").rvwHome,
    standIn: () =>
      signedInTable({
        [QUEUE_KEY]: [
          queueAnswer([
            queueNode({ number: OTHER_PR, title: "Rotate the widget cache", head: "a".repeat(40) }),
          ]),
        ],
      }),
    settings: () => ({}),
    run: async (run) => {
      const made = projectsOf(run.fixtures, "folders");
      const { page } = run;
      await page.getByText(START_PAGE_MARK).first().waitFor();
      const before = await until(async () => {
        const section = branchesSection(page);
        return (await section.count()) > 0 ? await section.innerText() : null;
      });
      run.observe("branchesBeforeAnyFolder", before);
      run.check(
        "with no projects folder, Your branches offers to choose one",
        before?.includes("Choose your projects folder…") === true,
        before,
      );

      await recordFolderDialog(run.app, [
        { canceled: true, filePaths: [] },
        { canceled: false, filePaths: [made.projects] },
        { canceled: false, filePaths: [made.projects] },
      ]);
      let section = await openBranchesSettings(run);
      run.observe("foldersRowEmpty", await section.innerText());
      run.check(
        "Settings ▸ Branches lists no folder yet",
        (await section.innerText()).includes("No folder yet."),
        await section.innerText(),
      );
      await section.getByRole("button", { name: "Add Folder…" }).click();
      await page.waitForTimeout(1000);
      run.check(
        "a cancelled dialog adds no folder",
        (await section.innerText()).includes("No folder yet.") &&
          (settingsFile(run).projectFolders ?? []).length === 0,
        { row: await section.innerText(), kept: settingsFile(run).projectFolders ?? null },
      );
      await section.getByRole("button", { name: "Add Folder…" }).click();
      const listed = await until(async () => {
        const text = await section.innerText();
        return text.includes(made.projects) ? text : null;
      });
      run.observe("foldersRowAdded", listed);
      run.check("the chosen folder is listed", listed !== null, listed);
      run.check(
        "main keeps the folder in settings.json",
        JSON.stringify(settingsFile(run).projectFolders) === JSON.stringify([made.projects]),
        settingsFile(run).projectFolders ?? null,
      );
      const dialogs = await folderDialogs(run.app);
      run.observe("folderDialogs", dialogs);
      run.check(
        "the folder came from main's own open dialog, asked for folders",
        dialogs.length === 2 &&
          dialogs.every((entry) => entry.properties.includes("openDirectory")),
        dialogs,
      );
      await run.shot("settings-folder-added");

      await section
        .getByRole("button", { name: `Stop listing branches from ${made.projects}` })
        .click();
      const removed = await until(async () => {
        const text = await section.innerText();
        return text.includes("No folder yet.") ? text : null;
      });
      run.check(
        "its remove button takes the folder away, in the row and in settings.json",
        removed !== null && (settingsFile(run).projectFolders ?? []).length === 0,
        { row: removed, kept: settingsFile(run).projectFolders ?? null },
      );
      await run.shot("settings-folder-removed");
      await section.getByRole("button", { name: "Add Folder…" }).click();
      await until(async () => ((await section.innerText()).includes(made.projects) ? true : null));
      await closeSettings(page);

      const text = await branchesListed(page, [HERE, AWAY]);
      run.observe("yourBranches", text);
      run.check(
        `Your branches lists ${HERE} and ${AWAY}`,
        text !== null && text.includes("shop"),
        text,
      );
      run.check(
        "and none of the default branch, the 60-day-old branch, the merged branch or someone else's",
        text !== null &&
          EXCLUDED.every((name) => !text.includes(name)) &&
          !/(^|\n)main(\n|$)/u.test(text),
        text,
      );
      const branches = await columnOf(page, 'section[aria-labelledby="branches-heading"]');
      const reviews = await columnOf(page, 'section[aria-labelledby="reviews-heading"]');
      const pulls = await columnOf(page, 'section[aria-labelledby="review-queue-heading"]');
      run.observe("columns", { branches, reviews, pulls });
      run.check(
        "Your branches is in the right column, under Reviews",
        branches?.index === 1 && reviews?.index === 1 && branches.top > reviews.top,
        { branches: branches?.index, reviews: reviews?.index },
      );
      run.check(
        "the left column is the pull requests and names no branch",
        pulls?.index === 0 &&
          pulls.text.includes("Rotate the widget cache") &&
          ![HERE, AWAY, ...EXCLUDED].some((name) => pulls.text.includes(name)),
        pulls?.text ?? null,
      );
      await run.shot("start-screen");
    },
  },

  "branches-command": {
    standIn: signedOut,
    setup: async (fixtures, appHome) => {
      projectsOf(fixtures, "command");
      await installRig(fixtures, appHome, "command");
    },
    teardown: (fixtures) => fixtures.shared.get("rig:command")?.dispose(),
    userData: (fixtures) => projectsOf(fixtures, "command").userData,
    rvwHome: (fixtures) => projectsOf(fixtures, "command").rvwHome,
    settings: (_standIn, fixtures) => ({
      agentCommand: `${SLOW} {worktree}`,
      projectFolders: [projectsOf(fixtures, "command").projects],
    }),
    run: async (run) => {
      const made = projectsOf(run.fixtures, "command");
      let page = run.page;
      await page.getByText(START_PAGE_MARK).first().waitFor();
      run.observe("yourBranches", await branchesListed(page, [HERE, AWAY]));

      // Review on the branch checked out in the reader's checkout.
      await focusWindow(run);
      await branchRow(page, HERE).getByRole("button", { name: "Review", exact: true }).click();
      const working = await rowWhen(page, HERE, (text) => text.includes("Reviewing"));
      run.observe("hereWhileRunning", working);
      run.check(
        `while ${SLOW} runs, the ${HERE} row reads as the agent working`,
        working !== null,
        working ?? (await branchRow(page, HERE).first().innerText()),
      );
      await run.shot("here-running");
      const first = await until(() => recordings(run.appHome)[0] ?? null, 30_000);
      run.observe("hereRecording", first && { argv: first.argv, cwd: first.cwd });
      run.check(
        `${SLOW} ran in the reader's checkout, REVIEWER_WORKTREE the checkout`,
        first?.cwd === made.repo &&
          first.env.REVIEWER_WORKTREE === made.repo &&
          first.argv[0] === made.repo,
        { cwd: first?.cwd ?? null, worktree: first?.env.REVIEWER_WORKTREE ?? null },
      );
      run.check(
        "a first review of the branch's tip against main",
        first?.env.REVIEWER_KIND === "review" &&
          first.env.REVIEWER_HEAD === made.hereTip &&
          first.env.REVIEWER_BASE === "main" &&
          first.env.REVIEWER_PR === "",
        first && {
          kind: first.env.REVIEWER_KIND,
          head: first.env.REVIEWER_HEAD,
          base: first.env.REVIEWER_BASE,
          pr: first.env.REVIEWER_PR,
        },
      );
      run.saveText("here-prompt.md", first?.env.REVIEWER_PROMPT ?? "");
      checkPrompt(run, HERE, first?.env.REVIEWER_PROMPT, {
        branch: HERE,
        checkout: made.repo,
        history: first?.env.REVIEWER_HISTORY,
      });
      const ended = await rowWhen(page, HERE, (text) => text.includes(`${SLOW} finished`), 30_000);
      run.observe("hereAfterRun", ended ?? (await branchRow(page, HERE).first().innerText()));

      // Review on the branch checked out nowhere: main's own worktree at the tip.
      await branchRow(page, AWAY).getByRole("button", { name: "Review", exact: true }).click();
      const second = await until(() => recordings(run.appHome)[1] ?? null, 30_000);
      const appWorktree = second?.cwd ?? null;
      const expectedRoot = join(made.userData, "worktrees", "local");
      run.observe("awayRecording", second && { argv: second.argv, cwd: second.cwd });
      run.check(
        `${SLOW} ran in main's worktree of ${AWAY} under userData/worktrees/local`,
        appWorktree !== null &&
          realpathSync(appWorktree).startsWith(realpathSync(made.userData)) &&
          appWorktree.includes("/worktrees/local/") &&
          appWorktree.endsWith(`/${AWAY}`) &&
          second.env.REVIEWER_WORKTREE === appWorktree,
        { cwd: appWorktree, expectedUnder: expectedRoot },
      );
      const detached =
        appWorktree === null
          ? null
          : spawnSync("git", ["symbolic-ref", "-q", "HEAD"], { cwd: appWorktree }).status;
      const wtHead =
        appWorktree === null
          ? null
          : spawnSync("git", ["rev-parse", "HEAD"], {
              cwd: appWorktree,
              encoding: "utf8",
            }).stdout.trim();
      run.check(
        "that worktree is detached at the branch's tip",
        wtHead === made.awayTip && detached === 1,
        { head: wtHead, tip: made.awayTip, symbolicRefExit: detached },
      );
      run.saveText("away-prompt.md", second?.env.REVIEWER_PROMPT ?? "");
      checkPrompt(run, AWAY, second?.env.REVIEWER_PROMPT, {
        branch: AWAY,
        checkout: appWorktree,
        history: second?.env.REVIEWER_HISTORY,
      });
      await rowWhen(page, AWAY, (text) => text.includes(`${SLOW} finished`), 30_000);

      // A review arrives from the reader's checkout, handed over as `rvw emit` opens one.
      const review = writeBranchReview(run, made.repo, made.rvwHome, HERE, "First look");
      run.observe("review", review);
      await run.app.evaluate(
        ({ app }, { argv, cwd }) => {
          app.emit("second-instance", {}, argv, cwd);
        },
        { argv: [process.execPath, ROOT, review, "--behind"], cwd: made.repo },
      );
      const opened = await until(async () =>
        (await page.locator('[role="tab"]').filter({ hasText: "First look" }).count()) > 0
          ? true
          : null,
      );
      run.check("the review rvw emit hands over opens as a tab", opened === true, opened);
      await run.shot("arrived");
      await closeTabFromMenu(run, "closeArrived");
      await page.getByText(START_PAGE_MARK).first().waitFor();
      const ready = await rowWhen(page, HERE, (text) => text.includes("Review ready"));
      run.observe("hereReady", ready ?? (await branchRow(page, HERE).first().innerText()));
      const readButton = branchRow(page, HERE).getByRole("button", { name: "Read", exact: true });
      run.check(
        `the ${HERE} row turns to Review ready, with Read`,
        ready !== null && (await readButton.count()) === 1,
        ready,
      );
      await run.shot("row-read");
      await readButton.click();
      const reopened = await until(async () =>
        (await page
          .locator('[role="tab"][aria-selected="true"]')
          .filter({ hasText: "First look" })
          .count()) > 0
          ? true
          : null,
      );
      run.check("Read opens the review", reopened === true, reopened);
      await closeTabFromMenu(run, "closeRead");
      await page.getByText(START_PAGE_MARK).first().waitFor();

      // A commit more on the branch, in the reader's checkout.
      const newTip = commitFile(made.repo, "retry.ts", "export const tries = 5;\n");
      await page.waitForTimeout(3000);
      run.observe("hereRightAfterCommit", await branchRow(page, HERE).first().innerText());
      await run.relaunch({ settings: {} });
      page = run.page;
      await page.getByText(START_PAGE_MARK).first().waitFor();
      const moved = await rowWhen(page, HERE, (text) => text.includes("New commits"));
      run.observe("hereAfterRescan", moved);
      const reReview = branchRow(page, HERE).getByRole("button", {
        name: "Re-review",
        exact: true,
      });
      run.check(
        `after a rescan the ${HERE} row offers Re-review`,
        moved !== null && (await reReview.count()) === 1,
        moved ?? (await branchRow(page, HERE).first().innerText()),
      );
      await focusWindow(run);
      await reReview.click();
      const third = await until(() => recordings(run.appHome)[2] ?? null, 30_000);
      run.check(
        "Re-review runs the command as a re-review since the reviewed tip, at the new tip",
        third?.env.REVIEWER_KIND === "re-review" &&
          third.env.REVIEWER_SINCE === made.hereTip &&
          third.env.REVIEWER_HEAD === newTip &&
          third.cwd === made.repo,
        third && {
          kind: third.env.REVIEWER_KIND,
          since: third.env.REVIEWER_SINCE,
          head: third.env.REVIEWER_HEAD,
          cwd: third.cwd,
        },
      );
      const historyPath = third?.env.REVIEWER_HISTORY ?? null;
      const history =
        historyPath !== null && existsSync(historyPath) ? readFileSync(historyPath, "utf8") : null;
      run.saveText("rereview-history.md", history ?? "");
      run.saveText("rereview-prompt.md", third?.env.REVIEWER_PROMPT ?? "");
      run.check(
        "the history file Re-review wrote lists the earlier review, its file and the commit it read",
        history !== null &&
          history.includes("One review of this branch was made in Reviewer.") &&
          history.includes(review) &&
          history.includes("Title: First look") &&
          history.includes(`Commit the last review here read: ${made.hereTip}`) &&
          history.includes("Commits on the branch since then: 1"),
        { historyPath, history },
      );
      run.check(
        "the history file is under userData/history/local",
        historyPath !== null && historyPath.startsWith(join(made.userData, "history", "local")),
        { historyPath, found: findUnder(join(made.userData, "history"), `${HERE}.md`) },
      );
      await rowWhen(page, HERE, (text) => text.includes(`${SLOW} finished`), 30_000);
      await run.shot("rereview");

      // The agent's second rvw init in that checkout.
      const again = rvw(made.repo, made.rvwHome, [
        "init",
        "--base",
        "main",
        "--head",
        HERE,
        "--json",
      ]);
      run.observe("secondInit", again);
      const report = again.status === 0 ? JSON.parse(again.stdout) : null;
      run.check(
        "a second rvw init replaces the emitted draft and names the review it became",
        again.status === 0 && report?.replaced === review,
        { status: again.status, replaced: report?.replaced ?? null, stderr: again.stderr },
      );
    },
  },

  "branches-copy": {
    standIn: signedOut,
    clipboard: true,
    setup: (fixtures) => {
      projectsOf(fixtures, "copy");
    },
    userData: (fixtures) => projectsOf(fixtures, "copy").userData,
    rvwHome: (fixtures) => projectsOf(fixtures, "copy").rvwHome,
    settings: (_standIn, fixtures) => ({ projectFolders: [projectsOf(fixtures, "copy").projects] }),
    run: async (run) => {
      const made = projectsOf(run.fixtures, "copy");
      const { page } = run;
      await page.getByText(START_PAGE_MARK).first().waitFor();
      run.observe("yourBranches", await branchesListed(page, [HERE, AWAY]));
      await focusWindow(run);
      await branchRow(page, AWAY).getByRole("button", { name: "Review", exact: true }).click();
      const said = await rowWhen(page, AWAY, (text) => text.includes("Prompt copied."));
      run.observe("awayAfterPress", said);
      const prompt = await until(async () => {
        const text = await run.copiedText();
        return text.includes(AWAY) ? text : null;
      }, 10_000);
      run.saveText("prompt.md", prompt ?? "");
      run.check(
        "without a command, the row says the prompt was copied",
        said !== null,
        said ?? (await branchRow(page, AWAY).first().innerText()),
      );
      const checkout = /in "([^"]+)"/u.exec(prompt ?? "")?.[1] ?? null;
      const history = /read "([^"]+)"/u.exec(prompt ?? "")?.[1] ?? null;
      run.check(
        "the copied prompt's checkout is main's worktree of the branch under userData/worktrees/local",
        checkout !== null &&
          checkout.startsWith(join(realpathSync(made.userData), "worktrees", "local")) &&
          checkout.endsWith(`/${AWAY}`) &&
          existsSync(checkout),
        checkout,
      );
      checkPrompt(run, "copied", prompt, { branch: AWAY, checkout, history });
      run.check(
        "and the row reads as the agent working",
        said?.includes("Reviewing") === true,
        said,
      );
      await run.shot("copied");
    },
  },

  "branches-archive": {
    standIn: signedOut,
    setup: (fixtures) => {
      projectsOf(fixtures, "archive");
    },
    userData: (fixtures) => projectsOf(fixtures, "archive").userData,
    rvwHome: (fixtures) => projectsOf(fixtures, "archive").rvwHome,
    settings: (_standIn, fixtures) => ({
      projectFolders: [projectsOf(fixtures, "archive").projects],
    }),
    run: async (run) => {
      const made = projectsOf(run.fixtures, "archive");
      await run.app.evaluate(({ BrowserWindow }) => {
        BrowserWindow.getAllWindows()[0]?.setSize(800, 500);
      });
      const undo = (page) => page.locator('[role="status"]').filter({ hasText: "Archived “" });
      const archivedEntry = (page) =>
        branchesSection(page).getByRole("button", { name: /^Archived/u });
      /** Whether HERE is in the section's own list, not the Archived one. */
      const listed = async (page) =>
        (await branchRow(page, HERE)
          .filter({ has: page.getByRole("button", { name: "Archive", exact: true }) })
          .count()) === 1;
      const stored = () => settingsFile(run).archive?.branches ?? {};

      await run.page.getByText(START_PAGE_MARK).first().waitFor();
      run.observe("yourBranches", await branchesListed(run.page, [HERE, AWAY]));
      run.check(
        "with nothing archived, Your branches has no Archived entry",
        (await archivedEntry(run.page).count()) === 0,
        await branchesSection(run.page).innerText(),
      );

      await branchRow(run.page, HERE).hover();
      const action = branchRow(run.page, HERE).getByRole("button", {
        name: "Archive",
        exact: true,
      });
      const shown = await until(async () =>
        (await action.evaluate((button) => getComputedStyle(button).opacity)) === "1" ? true : null,
      );
      run.check("hovering a branch row shows its Archive action", shown === true, shown);
      await run.shotAsIs("hover");
      await action.click();
      const gone = await until(async () => ((await listed(run.page)) ? null : true));
      const undoText = await until(async () =>
        (await undo(run.page).count()) === 1 ? undo(run.page).innerText() : null,
      );
      run.observe("undo", undoText);
      run.check(
        "Archive takes the branch out of Your branches at once and offers Undo",
        gone === true && undoText?.includes(HERE) === true && undoText.includes("Undo"),
        { gone, undoText },
      );
      await run.shot("undo");
      await undo(run.page).getByRole("button", { name: "Undo" }).click();
      const back = await until(async () => ((await listed(run.page)) ? true : null));
      run.check(
        "Undo puts the branch back, and main keeps nothing archived",
        back === true && Object.keys(stored()).length === 0,
        stored(),
      );

      await branchRow(run.page, HERE).hover();
      await branchRow(run.page, HERE).getByRole("button", { name: "Archive", exact: true }).click();
      await until(async () => ((await listed(run.page)) ? null : true));
      await until(async () => ((await undo(run.page).count()) === 0 ? true : null), 10_000);
      const count = await archivedEntry(run.page)
        .innerText()
        .catch(() => null);
      const entry = Object.values(stored())[0];
      run.observe("archivedEntry", { count, stored: stored() });
      run.check(
        "the section's foot reads Archived 1, and main keeps the branch with its tip",
        count?.replaceAll(/\s+/gu, "") === "Archived1" && entry?.head === made.hereTip,
        { count, stored: stored() },
      );
      await archivedEntry(run.page).scrollIntoViewIfNeeded();
      await run.shot("entry");
      await archivedEntry(run.page).click();
      const unarchive = branchesSection(run.page).getByRole("button", { name: "Unarchive" });
      await unarchive.waitFor();
      run.check(
        "the Archived entry opens the branch with Unarchive",
        (await unarchive.count()) === 1 &&
          (await branchesSection(run.page).innerText()).includes(HERE),
        await branchesSection(run.page).innerText(),
      );
      await unarchive.scrollIntoViewIfNeeded();
      await run.shot("open");

      await run.relaunch();
      await branchesListed(run.page, [AWAY]);
      await archivedEntry(run.page).waitFor();
      run.check(
        "after a relaunch the branch is still archived",
        !(await listed(run.page)),
        await branchesSection(run.page).innerText(),
      );
      await archivedEntry(run.page).click();
      await branchesSection(run.page).getByRole("button", { name: "Unarchive" }).click();
      const restored = await until(async () => ((await listed(run.page)) ? true : null));
      run.check(
        "Unarchive brings the branch back, and the Archived entry goes",
        restored === true &&
          (await archivedEntry(run.page).count()) === 0 &&
          Object.keys(stored()).length === 0,
        { section: await branchesSection(run.page).innerText(), stored: stored() },
      );
      await run.shot("unarchived");

      // Archived again, then a commit on it: the rescan of a relaunch brings it back for good.
      await branchRow(run.page, HERE).hover();
      await branchRow(run.page, HERE).getByRole("button", { name: "Archive", exact: true }).click();
      await until(async () => ((await listed(run.page)) ? null : true));
      const movedTip = commitFile(made.repo, "retry.ts", "export const tries = 5;\n");
      await run.relaunch();
      const returned = await until(async () => ((await listed(run.page)) ? true : null));
      run.observe("afterNewCommit", { movedTip, stored: stored() });
      run.check(
        "a new commit on an archived branch brings it back, out of the archive",
        returned === true &&
          (await archivedEntry(run.page).count()) === 0 &&
          Object.keys(stored()).length === 0,
        { section: await branchesSection(run.page).innerText(), stored: stored() },
      );
      await run.shot("new-commit");
    },
  },

  "branches-paste": {
    // Reviews dir of its own: the shared one holds a review of acme/widget#42, which makes the
    // pasted row a Re-review.
    rvwHome: (fixtures) => {
      const home = join(fixtures.scratch, "branches-paste-rvw-home");
      mkdirSync(join(home, "reviews"), { recursive: true });
      return home;
    },
    standIn: () =>
      signedInTable({
        [QUEUE_KEY]: [
          queueAnswer([
            queueNode({ number: OTHER_PR, title: "Rotate the widget cache", head: "a".repeat(40) }),
          ]),
        ],
        [PR_ENDPOINT]: [
          jsonAnswer(
            pullRequestJson({
              head: "b".repeat(40),
              baseSha: "c".repeat(40),
              title: "Pasted pull request",
            }),
          ),
        ],
      }),
    settings: () => ({}),
    run: async (run) => {
      const { page } = run;
      const queue = queueSection(page);
      await queue.getByText("Rotate the widget cache").waitFor();
      const field = page.getByLabel("Search, or paste a pull request link", { exact: true });
      await field.fill(`https://github.com/${PR.owner}/${PR.repo}/pull/${PR.number}`);
      const text = await until(async () => {
        const said = await queue.innerText();
        return said.includes("Pasted pull request") ? said : null;
      });
      run.observe("leftColumn", text ?? (await queue.innerText()));
      const review = queue.getByRole("button", { name: "Review", exact: true });
      run.check(
        "a pasted link to a pull request the queue does not list draws its row, with Review",
        text !== null && (await review.count()) === 1,
        text,
      );
      run.check(
        "and not the queue's row",
        text !== null && !text.includes("Rotate the widget cache"),
        text,
      );
      await run.shot("pasted");
    },
  },
};
