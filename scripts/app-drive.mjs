import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir, userInfo } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { COMMAND_SCENARIOS } from "./app-drive-command.mjs";
import { FORM_SCENARIOS } from "./app-drive-forms.mjs";
import { GITHUB_SCENARIOS } from "./app-drive-github.mjs";
import { SUMMARY_SCENARIOS } from "./app-drive-summary.mjs";
import { TAB_SCENARIOS } from "./app-drive-tabs.mjs";
import { WATCH_SCENARIOS } from "./app-drive-watch.mjs";
import {
  clipboardHolds,
  descendants,
  isGroupAlive,
  stillAlive,
  DRAFT,
  MAIN_ENTRY,
  PR,
  PR_ENDPOINT,
  STAND_IN_LOGIN,
  auditGhCalls,
  checkGhCalls,
  clickMenu,
  compareEndpoint,
  connectionSentence,
  copiedText,
  emitReview,
  git,
  holdClipboard,
  inboxEndpoint,
  queueAnswer,
  QUEUE_KEY,
  jsonAnswer,
  keepHolding,
  launch,
  makeRepo,
  makeStandIn,
  menuItem,
  openedAfter,
  pullRequestJson,
  quit,
  recorded,
  releaseClipboard,
  restPointer,
  ROOT,
  settle,
  signedInTable,
  survivors,
  until,
} from "./app-drive-lib.mjs";

// Drives the built app — main process, IPC, real git, the real spawn path for `gh` — through
// named scenarios, so a change to the GitHub features can be seen working in the app itself and
// not only in the browser preview, which has no main process.
//
//   bun run build && node scripts/app-drive.mjs <outDir> <scenario>...
//
// Each scenario launches its own app (some launch it again on the same userData), saves
// `<scenario>-*.png` and `<scenario>.json` (what it saw: texts, the status main answered, the URLs
// the app asked the OS to open, every `gh` command line, any request to GitHub it blocked),
// `<scenario>.gh-calls.json` (each `gh` run's argv and stdin, nothing of its environment) and
// `<scenario>.main.log` (main's stdout and stderr), closes the app and checks that neither it nor
// any `gh` it ran is still alive, and that every process under it just before it quit is gone
// once its helpers have had a moment to follow it out — except a process group the scenario says
// is meant to outlive the app (the reader's command in `command-outlives-quit`), which the driver
// waits for instead and reports whether it ended. Every scenario that ran `gh` also holds each command line to the
// fixed forms `gh/call.ts` writes and each GraphQL body to `graphql-documents.ts`. A scenario that
// cannot run says why in its JSON; `passed` is true only for checks it saw pass. Exit 0 when every
// scenario passed or was skipped (`ssh-alias`, on a machine it cannot run on), 1 when one did not,
// 2 when the driver itself could not start.
//
//   no-gh       no gh anywhere and `ghPath` empty (main's own key in settings.json, written
//               before launch the way a 0.6.0 file holds it; the window cannot set it): what
//               Settings ▸ GitHub's connection sentence says (read by its id; missing fails),
//               which rows and folds the tab draws for a missing gh, and what `github:status`
//               answers (`gh: missing`).
//   gh-ready    `ghPath` names a stand-in gh signed in as `octocat`: the status reads ready with
//               that login, the connection sentence names it, the tab draws no username row and
//               folds the token block and Advanced, and Review Pull Request… draws no inbox:
//               with gh ready the start screen's queue is the reader's list (`review-queue`).
//   pr-session  a review emitted by the real CLI with `--pr acme/widget#42`, opened the way
//               `rvw open` opens one (on the app's argv): the Summary, its callout saying the
//               pull request's head moved two commits past the reviewed one, which the review
//               does not cover (the stand-in serves the pull request and the compare), its facts
//               line and the rail's bar spelling the branches alike, the CLI notice — up exactly when the files main
//               reads say it should be, and then not overlapping the name line — the tab, the
//               rail's bar, File ▸ Open Pull Request on GitHub enabled, and the URL `g` asks the
//               OS to open.
//   cli-notice  pr-session again with `HOME` a scratch directory whose `~/.local/bin/rvw` is
//               someone else's launcher, so the notice must be up on any machine: it is, it says
//               so, and it does not cover the pull request block's name line. No file under the reader's home is
//               read or written for it, and Fix is never pressed.
//   ssh-alias   a checkout whose origin is `git@<alias>:acme/aliased.git`, where `<alias>` is a
//               `Host` in the reader's own `~/.ssh/config` that `ssh -G` resolves to github.com:
//               the app's locate for `acme/aliased#1` finds it, by asking `/usr/bin/ssh -G` what
//               the alias stands for (ssh reads its configuration and connects to nothing). It
//               reads the reader's ssh configuration and writes nothing: OpenSSH takes
//               `~/.ssh/config` from the account's home directory, not from `$HOME`, so no scratch
//               directory can stand in for it. The driver reads that file's `Host` lines (not the
//               files it `Include`s) to find an alias, and asks `ssh -G` about each, which runs any
//               `Match exec` the reader's configuration names, as every `git fetch` from such a
//               remote does. On a machine with no such alias the scenario reports `skipped`, which
//               is neither a pass nor a failure.
//   guided-file a file the guided build of rvw wrote (`src/tools/guided-artifacts/everything`,
//               which uses everything that build added: the overview's lede, steps and flow
//               picture, a layer's focus and skeleton picture, whole-file ranges), alone in a
//               reviews directory of its own: the start screen lists it by its title, it opens
//               from there on its Summary, which says in one line what this build left out of it,
//               its Guide draws its chapters and its lede, the diff its two comments, the whole-file ranges' files are
//               under Not covered, and the line is still there after the app is quit and started
//               again. Beside it the guided build's bare-title file (`title-only`), whose overview
//               this build leaves out whole: it opens on the diff, and the line is at the head of
//               the rail instead, before and after a second relaunch. No gh, and neither file
//               names a pull request, so nothing asks GitHub.
//   keys-and-menus
//               File ▸ Open Pull Request on GitHub disabled on the start screen and on a review
//               that names no pull request (where `g` opens nothing), `⇧G` on a file of a pull
//               request's review asking for that file in the pull request's Files view, and the
//               Settings ▸ GitHub link in the inbox's sentence opening Settings on the GitHub tab.
//
// The scenarios that post, fetch and make worktrees, and those of the activity lines under a pull
// request's name, are `app-drive-github.mjs`'s (`post-through-gh`, `diff-restore-short`,
// `diff-restore-long`, `history`, `post-stopped-last`, `post-stopped-partway`, `post-stopped-submitted`,
// `post-stopped-already-pending`, `review-pull-request`,
// `fetch-new-commits`, `pr-activity`, `pr-activity-anonymous`, `pr-activity-withheld`,
// `focus-refresh`, `sign-in-lost`, `gh-states`, `review-queue`, `queue-review`, `queue-re-review`,
// `queue-no-checkout`, `queue-no-history`); its header says what each proves and what
// stands in for GitHub there. The two `diff-restore` ones are there because the short one needs
// post-through-gh's review, and `history` beside them because it reuses the long one's. The reader's command's are `app-drive-command.mjs`'s
// (`command-confirm`, `command-run`, `command-fail`, `command-outlives-quit`): saved through main's
// own dialog, run by Review in the reader's login shell, failing, refused, outliving the app and
// stopped, on a scratch machine of recorders. A review's three forms, a `.reviewer` folder, its
// `.reviewer.zip` and a `.reviewer.json`, opened and compared, are `app-drive-forms.mjs`'s
// (`review-forms`). The Summary end to end, from a review the built `rvw` wrote verb by verb —
// what it says, a row opened, marked, opened in the diff and returned to, `o` and `⇧O`, a
// relaunch, and Post from a row on a pull request's review — is `app-drive-summary.mjs`'s
// (`summary`). The tab strip's close buttons, crowded and given room back, are
// `app-drive-tabs.mjs`'s (`tab-close`). Main's background check of the review queue is
// `app-drive-watch.mjs`'s (`queue-watch`, `queue-watch-sleep`, `queue-watch-banner`,
// `queue-watch-paused`): turned on and off, told by the Dock and by a banner, the rows marked
// New, a click on the notification, sleep and the screen lock, and gh not connected, with main's
// notification and Dock replaced by recorders, so nothing is shown on the machine, and every check
// after the first reached by a sleep and a wake, so no product constant is shortened.
//
// **Every screenshot is of a still screen.** The shot first moves the pointer to a spot with no
// control or tooltip trigger under it and waits for every tooltip to close (`app-drive-lib.mjs`'s
// `restPointer`): a shot once caught the tooltip of the button the pointer had last clicked. Then
// it waits until no finite animation or transition runs and no closed dialog is still mounted
// (`settle`): a dialog fades and zooms in and out, and a shot taken during it showed two dialogs
// at once, or a tab and a chevron in the state they were leaving. A shot with a tooltip still open,
// or the screen never settled for, still saves, and fails a check that says what was there.
//
// **The gh is a stand-in.** `src/main/github/gh-stand-in.mjs`, the tests' own, run in place behind
// a launcher written here with a table of canned answers beside it — `gh-fixture.ts` cannot be
// imported from plain node (TypeScript, extensionless imports). It answers `--version`, `auth
// status` and the `api` calls a scenario lists, and refuses anything else. No real gh is run.
//
// **Nothing reaches GitHub.** The app is started with Chromium's `--host-resolver-rules` mapping
// github.com and its subdomains to "not found", which holds from the first instruction, for main's
// `net.request` and the window alike; and once it is up, main's default session cancels and
// records any request to those hosts, so a scenario that tried one says so in its JSON.
// `shell.openExternal` is replaced in main by a recorder, so no browser opens either, and so is
// `dialog.showMessageBox`, answered Cancel unless the scenario queued another press. The
// scenarios are chosen so none should try: no GitHub username is set where gh is not ready
// (the inbox would search anonymously), and a review whose comments carry a `postable` (which
// sends the app to GitHub for its diff check) is opened only with the stand-in gh ready. The one
// exception is a scenario that is about what an anonymous reader's app asks: it names the
// requests it expects cancelled (`blocked`) and checks them itself, and any other fails it. git's
// side of GitHub is a local bare repository behind `url.<path>.insteadOf` in a scratch git config
// handed to the launched app alone (`GIT_CONFIG_GLOBAL`, which the app's git runner passes
// through), never the reader's.
//
// **What it reads of the reader's, and what it never writes.** Every launch runs with a scratch
// `HOME` of its scenario's own and `SHELL=/bin/sh`, and without `XDG_CONFIG_HOME`. What follows
// `HOME` in the app follows it there: main's probe for gh — the account's login shell
// (`os.userInfo().shell`, which `$SHELL` does not change) run as `-ilc` with the environment main
// builds — reads the system's startup files under `/etc` and none of the reader's, since every
// `~/.z*` and `~/.bash*` it looks for is under the scratch `HOME`; the CLI notice looks for rival
// `rvw`s in the scratch `~/.local/bin` and `~/bin`; git finds no global config there, or the
// scratch one a scenario hands it (`GIT_CONFIG_GLOBAL`). Each scenario's JSON checks that every gh
// the app ran had the scratch `HOME`. Each launch gets its own scratch userData through Electron's
// own `--user-data-dir`, which an unpackaged run honours after `app.setName` — every store,
// progress record, worktree, Chromium cache and the single-instance lock move with it — and the
// driver checks `app.getPath("userData")` before it does anything, quitting the app if it is not
// the scratch one. `RVW_HOME` points the CLI's reviews directory, and the app's recents, at a
// scratch directory too. Still read: `ssh-alias` reads the reader's ssh configuration (its entry
// above says why it must), and the owner listing below stats the reader's files. A scenario whose
// app copies holds the clipboard first (`holdClipboard`): when everything on it is a format
// Electron can write back, it is kept in memory and put back before the app quits, and the JSON
// says whether every format and content came back; when it holds anything else, nothing writes to
// the system clipboard at all, the window's copies go to a list in the page, and the JSON says the
// system clipboard was not checked. The one path nothing moves is `app.getPath("logs")`
// (`~/Library/Logs/Reviewer`), written only if main crashes. Everything scratch is under one temp
// directory, removed at the end, after every app is quit — a launch that fails after Electron
// started quits its app before it throws; `--keep` leaves the directory and prints where. Before
// the first scenario and after the last, the driver lists by stat alone what of the reader's own
// it could touch — the app's userData and logs, `~/.rvw`, `~/.gitconfig`, `~/.local/bin/rvw` —
// into `owner-<name>-before.txt` and `-after.txt`, with the lines that differ in
// `owner-<name>.diff`, and says whether any differ. A difference is reported, not failed on: the
// reader's own Reviewer may be running. The driver never presses the CLI notice's Fix.

/** The pull request ssh-alias locates, on the repository its alias remote names. */
const ALIAS_PR = { host: "github.com", owner: "acme", repo: "aliased", number: 1 };
/** One no known checkout has a remote for. */
const CONTROL_PR = { host: "github.com", owner: "acme", repo: "elsewhere", number: 1 };

/** The guided build's artifact guided-file opens: the corpus `src/tools/guided-artifacts.test.ts`
 * holds, so the file the unit test reads and the one the built app opens are one file. */
const GUIDED_ARTIFACT = join(ROOT, "src", "tools", "guided-artifacts", "everything.reviewer.json");
const GUIDED_TITLE = "Clients hold one socket instead of polling";
/** The line `components/LeftOutLine.tsx` draws for it, as `innerText` reads it. */
const GUIDED_LINE =
  "Written by another version of rvw. Not shown here: visual, focus, 2 ranges that cover a whole file.";
/** The guided build's file with a bare-title overview, which this build leaves out whole, and
 * the line the rail draws for it in the overview row's place. Listed by its range, having no
 * title left. */
const GUIDED_TITLE_ONLY = join(
  ROOT,
  "src",
  "tools",
  "guided-artifacts",
  "title-only.reviewer.json",
);
const TITLE_ONLY_ROW = /^main → feature/u;
const TITLE_ONLY_LINE = "Written by another version of rvw. Not shown here: overview.";
/** Its chapters, the lede read into the overview's body, and its two comments. */
const GUIDED_CHAPTERS = [
  "Number events per stream",
  "Subscribe instead of polling",
  "Open the socket",
  "Say so in the readme",
];
const GUIDED_LEDE = "Clients polled every 2 s and missed events between polls";
const GUIDED_COMMENTS = [
  "Nothing reconnects when the socket drops.",
  "A module-level map survives across tests.",
];

/** guided-file's reviews home: the guided artifact and nothing else, so the start screen's one
 * row is it. */
function guidedRvwHome(fixtures) {
  return join(fixtures.scratch, "guided-rvw-home");
}

/** Whether each of `texts` is on the page somewhere, by name. */
async function textsShown(page, texts) {
  const shown = {};
  for (const text of texts) {
    shown[text] = (await page.getByText(text, { exact: false }).count()) > 0;
  }
  return shown;
}

/** The left-out line once it is drawn, or null: `#summary-left-out` on the Summary, under the
 * change's facts, `#rail-left-out` at the head of the rail (`components/LeftOutLine.tsx`). */
function leftOutLine(page, id = "summary-left-out") {
  const line = page.locator(`#${id}`);
  return until(async () => ((await line.count()) > 0 ? (await line.innerText()).trim() : null));
}

/** The account's ssh configuration. OpenSSH reads `~/.ssh/config` from the home directory in the
 * password database, not from `$HOME`. */
const SSH_CONFIG = join(userInfo().homedir, ".ssh", "config");
/** A host the app asks ssh about (`shared/node/ssh-host.ts`'s `SSH_ALIAS`): a concrete name, no
 * pattern, nothing ssh could read as an option. */
const SSH_ALIAS = /^[A-Za-z0-9][A-Za-z0-9.-]*$/u;
/** The inbox rows the stand-in serves for gh-ready: one public, one in a private repository. */
const INBOX_ROWS = [
  {
    owner: "acme",
    repo: "widget",
    number: 42,
    title: "Retry the widget fetch with backoff",
    author: "hubot",
  },
  {
    owner: "octo-private",
    repo: "billing-core",
    number: 7,
    title: "Rotate the invoice signing key (private repository)",
    author: "monalisa",
  },
];

/** GitHub's head in the pr-session scenario: a commit past the one the review read. */
const MOVED_HEAD = "e".repeat(40);

/** Where main looks for an `rvw` that answers before its own (`main/cli-install.ts`'s
 * `shadowDirs`), under a home directory. */
const SHADOW_DIRS = [".local/bin", "bin"];
const HOMEBREW_RVW = "/opt/homebrew/bin/rvw";
const INSTALLED_RVW = "/usr/local/bin/rvw";

// --- fixtures --------------------------------------------------------------------------------

function inboxBody() {
  const updated = new Date(Date.now() - 3_600_000).toISOString().replace(/\.\d+Z$/u, "Z");
  return JSON.stringify({
    total_count: INBOX_ROWS.length,
    incomplete_results: false,
    items: INBOX_ROWS.map((row, index) => ({
      url: `https://api.github.com/repos/${row.owner}/${row.repo}/issues/${row.number}`,
      repository_url: `https://api.github.com/repos/${row.owner}/${row.repo}`,
      html_url: `https://github.com/${row.owner}/${row.repo}/pull/${row.number}`,
      id: 4_000_000_000 + index,
      number: row.number,
      title: row.title,
      user: { login: row.author, id: 100 + index, type: "User" },
      state: "open",
      draft: false,
      created_at: updated,
      updated_at: updated,
      pull_request: {
        url: `https://api.github.com/repos/${row.owner}/${row.repo}/pulls/${row.number}`,
        html_url: `https://github.com/${row.owner}/${row.repo}/pull/${row.number}`,
        merged_at: null,
      },
    })),
  });
}

function buildFixtures(scratch) {
  const rvwHome = join(scratch, "rvw-home");
  const repo = makeRepo(join(scratch, "widget"));
  const prArtifact = emitReview(scratch, rvwHome, repo, DRAFT, ["--pr", "acme/widget#42"]);

  // A clone whose origin ssh-alias points at an ssh host alias — the URL is set, never fetched —
  // and back at the fixture repository after. A review of it in the scratch reviews directory is
  // how the app comes to know the checkout (recents).
  const clone = join(scratch, "alias-clone");
  git(scratch, "clone", "-q", repo.path, clone);
  const plainArtifact = emitReview(scratch, rvwHome, { ...repo, path: clone }, DRAFT, []);

  return {
    scratch,
    rvwHome,
    repo,
    prArtifact,
    plainArtifact,
    clone: realpathSync(clone),
    /** Fixtures only some scenarios need, built by the first that asks and shared after. */
    shared: new Map(),
  };
}

/** The pr-session stand-in: GitHub's head two commits past the reviewed one. */
function movedTable(fixtures) {
  return signedInTable({
    [PR_ENDPOINT]: [jsonAnswer(pullRequestJson({ head: MOVED_HEAD, baseSha: fixtures.repo.base }))],
    [compareEndpoint(fixtures.repo.head, MOVED_HEAD)]: [
      jsonAnswer({ status: "ahead", ahead_by: 2, behind_by: 0, commits: [], files: [] }),
    ],
  });
}

// --- scenarios -------------------------------------------------------------------------------

/** The id of the CLI notice's strip (`CliBanner.tsx`). */
const CLI_NOTICE_ID = "cli-notice";

/** Settings ▸ GitHub, opened through the app menu: the connection sentence, and the panel's text
 * as lines. */
async function readGitHubSettings(run) {
  const opened = await clickMenu(run.app, ["Reviewer", "Settings…"]);
  run.observe("settingsOpenedFromMenu", opened);
  await run.page.getByRole("tab", { name: "GitHub" }).click();
  const panel = run.page.getByRole("tabpanel");
  await panel.waitFor();
  const sentence = await connectionSentence(run);
  const text = await panel.innerText();
  const lines = text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
  run.observe("settingsGitHubText", lines);
  return { sentence, lines };
}

/** The rows and folds Settings ▸ GitHub draws, by the words that start them
 * (`lib/github-settings-tab.ts` decides which, per state). */
const GITHUB_TAB_PARTS = [
  "GitHub username",
  "Where gh is",
  "Use gh when it is installed",
  "Use a token instead",
  "Create a token on GitHub",
  "Advanced",
];

/** Which of `GITHUB_TAB_PARTS` the panel's lines show. */
function githubTabParts(lines) {
  return GITHUB_TAB_PARTS.filter((part) => lines.includes(part));
}

function bridgeStatus(page) {
  return page.evaluate(() => window.reviewer.getGitHubStatus());
}

/** Whether main should be showing the CLI notice, worked out here from the files it reads
 * (`main/cli-install.ts`'s `cliStatus`): no launcher at /usr/local/bin, or an `rvw` in one of the
 * directories a shell searches first that does not run this checkout's bundle. The marker is the
 * shim's own line naming the bundle, which an app run from `appPath` writes and looks for. */
function expectedCliNotice(home, appPath) {
  const marker = `RVW='${join(appPath, "dist", "rvw.js")}'`;
  const rivals = [...SHADOW_DIRS.map((dir) => join(home, dir, "rvw")), HOMEBREW_RVW].filter(
    (candidate) => {
      if (!existsSync(candidate)) {
        return false;
      }
      try {
        return !readFileSync(candidate, "utf8").includes(marker);
      } catch {
        return true;
      }
    },
  );
  const installed = existsSync(INSTALLED_RVW);
  return { installed, rivals, up: !installed || rivals.length > 0, marker };
}

/** The pull request identity block and the CLI notice, as boxes on screen. */
function noticeBoxes(page) {
  return page.evaluate((noticeId) => {
    const box = (element) => {
      if (element === null || element === undefined) {
        return null;
      }
      const rect = element.getBoundingClientRect();
      return { top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right };
    };
    const section = [...document.querySelectorAll("section")].find((element) =>
      element.getAttribute("aria-label")?.startsWith("Pull request "),
    );
    const notice = document.getElementById(noticeId);
    return {
      notice: box(notice),
      noticeText: notice?.innerText ?? null,
      identityLine: box(section?.firstElementChild),
    };
  }, CLI_NOTICE_ID);
}

/** The CLI notice is up exactly when the files main reads say it should be — waited for, since it
 * arrives after main answers — and, when up, takes its own height above the identity line. */
async function checkCliNotice(run, home) {
  const expected = expectedCliNotice(home, run.where.appPath);
  run.observe("cliNoticeExpected", { home, appPath: run.where.appPath, ...expected });
  const status = await run.page.evaluate(() => window.reviewer.getCliStatus());
  run.observe("cliStatusFromMain", status);
  run.check(
    "main's CLI status agrees with the files it reads",
    status.installed === expected.installed &&
      (status.shadowedBy !== null) === expected.rivals.length > 0,
    { status, expected },
  );
  // Up: wait for it. Not up: give it the same chance to appear wrongly — the renderer asks main
  // once on mount and again on focus, both long done by the time the overview's facts are drawn.
  const shown = await until(
    () => run.page.evaluate((id) => document.getElementById(id) !== null, CLI_NOTICE_ID),
    expected.up ? undefined : 2000,
  );
  const boxes = await noticeBoxes(run.page);
  run.observe("cliNoticeAndIdentityBoxes", boxes);
  run.check(
    expected.up
      ? "the CLI notice is up, as it should be"
      : "no CLI notice is up, as none should be",
    (shown === true) === expected.up,
    boxes.noticeText,
  );
  const overlaps =
    boxes.notice !== null &&
    boxes.identityLine !== null &&
    boxes.notice.top < boxes.identityLine.bottom &&
    boxes.identityLine.top < boxes.notice.bottom &&
    boxes.notice.left < boxes.identityLine.right &&
    boxes.identityLine.left < boxes.notice.right;
  run.check(
    boxes.notice === null
      ? "no CLI notice is up, so nothing covers the identity line"
      : "the CLI notice does not overlap the identity line",
    boxes.identityLine !== null && !overlaps,
    boxes,
  );
  return boxes;
}

/** pr-session's run, with the home directory main reads for the CLI notice. */
async function drivePullRequestSession(run, home) {
  const identity = run.page.locator('section[aria-label^="Pull request "]');
  const shown = await identity
    .first()
    .waitFor()
    .then(() => true)
    .catch(() => false);
  const overviewName = shown ? await identity.first().getAttribute("aria-label") : null;
  run.observe("overviewIdentity", shown ? await identity.first().innerText() : null);
  run.check(
    "the Summary names acme/widget #42",
    overviewName === "Pull request acme/widget #42",
    overviewName,
  );
  const movedText = await until(async () => {
    const text = shown ? await identity.first().innerText() : "";
    return text.includes("after this review") ? text : null;
  });
  run.observe("overviewIdentityMoved", movedText);
  run.check(
    "the pull request block says 2 commits were pushed after this review, which it does not cover, and offers no fetch",
    movedText?.includes("2 commits were pushed after this review. It does not cover them.") ===
      true && !movedText.includes("Fetch new commits"),
    movedText,
  );
  run.check(
    "the facts line spells the branches feature → main",
    movedText?.includes("feature → main") === true,
    movedText,
  );
  const blockLinks = await identity
    .first()
    .locator("a")
    .evaluateAll((anchors) =>
      anchors.map((anchor) => ({
        text: anchor.textContent?.trim() ?? "",
        href: anchor.getAttribute("href"),
      })),
    )
    .catch(() => null);
  run.observe("overviewIdentityLinks", blockLinks);
  run.check(
    "the name is the block's link to the pull request, and no Open on GitHub button is drawn",
    blockLinks?.[0]?.text === "acme/widget #42" &&
      blockLinks[0].href === `https://github.com/${PR.owner}/${PR.repo}/pull/${PR.number}` &&
      movedText?.includes("Open on GitHub") === false,
    blockLinks,
  );

  const notice = await checkCliNotice(run, home);
  await run.shot("overview");

  const tabs = await run.page
    .locator('[role="tablist"][aria-label="Open reviews"] [role="tab"]')
    .allInnerTexts();
  run.observe("tabs", tabs);
  run.check(
    "a tab is named for #42",
    tabs.some((tab) => tab.includes("#42")),
    tabs,
  );

  const railLabel = await run.page.evaluate(
    () =>
      [...document.querySelectorAll("span")]
        .map((span) => span.textContent ?? "")
        .find((text) => text.startsWith("#42 · ")) ?? null,
  );
  run.observe("railBarLabel", railLabel);
  run.check(
    "the rail's bar reads #42 · feature → main, the facts line's spelling, and no commit range",
    railLabel === "#42 · feature → main",
    railLabel,
  );

  const item = await menuItem(run.app, "open-pull-request-on-github");
  run.observe("openPullRequestMenuItem", item);
  run.check("File ▸ Open Pull Request on GitHub is enabled", item?.enabled === true, item);

  await run.page.keyboard.press("g");
  const opened = await openedAfter(run.app, 0);
  run.observe("openedOnG", opened);
  const expected = `https://github.com/${PR.owner}/${PR.repo}/pull/${PR.number}`;
  run.check(`g asks the OS to open ${expected}`, opened?.[0] === expected, opened);
  await run.shot("after-g");
  return notice;
}

/** A scratch home whose `~/.local/bin/rvw` runs some other bundle — never this checkout's. */
function rivalHome(dir) {
  const bin = join(dir, ".local", "bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(
    join(bin, "rvw"),
    '#!/bin/sh\nRVW=\'/nonexistent/elsewhere/rvw.js\'\nexec node "$RVW" "$@"\n',
    { mode: 0o755 },
  );
  return dir;
}

/** A path's digest as GitHub's Files view keys a file (`lib/github-links.ts`'s `sha256Hex`). */
function sha256Hex(text) {
  return createHash("sha256").update(text).digest("hex");
}

/** The host `ssh -G` says it would connect to for `alias`, lowercased, or null. */
function sshHostname(alias) {
  const ssh = spawnSync("/usr/bin/ssh", ["-G", "--", alias], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 5000,
  });
  if (ssh.status !== 0) {
    return null;
  }
  const lines = [...ssh.stdout.matchAll(/^hostname\s+(\S+)\s*$/gmu)];
  return lines.at(-1)?.[1]?.toLowerCase() ?? null;
}

/** A `Host` alias in the reader's ssh configuration that ssh resolves to github.com, or null when
 * there is none. Reads the file's own `Host` lines, not the files it `Include`s, and asks ssh
 * about each concrete one; writes nothing. */
function githubSshAlias() {
  let text;
  try {
    text = readFileSync(SSH_CONFIG, "utf8");
  } catch {
    return null;
  }
  const aliases = text
    .split("\n")
    .flatMap((line) => /^\s*host[\s=]+(.+)$/iu.exec(line)?.[1]?.trim().split(/\s+/u) ?? [])
    .filter((name) => SSH_ALIAS.test(name) && name.toLowerCase() !== "github.com");
  return [...new Set(aliases)].find((alias) => sshHostname(alias) === "github.com") ?? null;
}

/** What Settings ▸ GitHub's Where gh is says beside Choose…, or null while it is not drawn. */
async function ghLocationValueText(page) {
  const value = await until(() =>
    page.evaluate(() => document.getElementById("gh-location-value")?.textContent ?? null),
  );
  return value?.trim() ?? null;
}

const SCENARIOS = {
  "no-gh": {
    settings: () => ({ ghPath: "" }),
    run: async (run) => {
      const status = await bridgeStatus(run.page);
      run.observe("githubStatus", status);
      run.check("github:status says gh is missing", status.gh.kind === "missing", status.gh);
      const { sentence, lines } = await readGitHubSettings(run);
      run.observe("connectionSentence", sentence);
      run.check("Settings ▸ GitHub draws the connection sentence", sentence !== null, sentence);
      // No gh: the username for the inbox, Where gh is outside the fold (choosing the file is a
      // fix), the token block open, and Use gh folded under Advanced.
      const parts = githubTabParts(lines);
      run.check(
        "with gh missing, Settings ▸ GitHub draws the username, Where gh is, the token block open, and Advanced folded",
        JSON.stringify(parts) ===
          JSON.stringify([
            "GitHub username",
            "Where gh is",
            "Use a token instead",
            "Create a token on GitHub",
            "Advanced",
          ]),
        parts,
      );
      const where = await ghLocationValueText(run.page);
      run.observe("whereGhIs", where);
      run.check("with gh missing, Where gh is says Not found", where === "Not found", where);
      await run.shot("settings-github");
    },
  },

  "gh-ready": {
    standIn: () =>
      signedInTable({
        [`GET ${inboxEndpoint("@me")}`]: [
          {
            status: 200,
            headers: {
              "content-type": "application/json; charset=utf-8",
              "x-ratelimit-limit": "30",
              "x-ratelimit-remaining": "29",
              "x-ratelimit-resource": "search",
            },
            body: inboxBody(),
          },
        ],
        [QUEUE_KEY]: [queueAnswer([])],
      }),
    // No GitHub username in Settings. The stand-in still answers the inbox's `@me` search, so a
    // dialog that asked it would list the rows and fail the check: with gh ready the start
    // screen's queue (here empty) is the reader's list, and the dialog draws no inbox.
    settings: (standIn) => ({ ghPath: standIn.path }),
    run: async (run) => {
      const status = await bridgeStatus(run.page);
      run.observe("githubStatus", status);
      run.check(
        `github:status says gh is ready as ${STAND_IN_LOGIN}`,
        status.gh.kind === "ready" && status.gh.login === STAND_IN_LOGIN,
        status.gh,
      );
      const username = await run.page.evaluate(() =>
        window.reviewer.getSettings().then((settings) => settings.githubUsername ?? null),
      );
      run.observe("githubUsernameInSettings", username);
      run.check("no GitHub username is set in Settings", username === null, username);
      const { sentence, lines } = await readGitHubSettings(run);
      run.observe("connectionSentence", sentence);
      run.check(
        `Settings ▸ GitHub names ${STAND_IN_LOGIN}`,
        sentence?.includes(STAND_IN_LOGIN) === true,
        sentence,
      );
      // gh connected: the sentence and Check again, then two folds, and nothing else.
      const parts = githubTabParts(lines);
      run.observe("settingsGitHubParts", parts);
      run.check(
        "with gh connected, Settings ▸ GitHub draws no username row, and the token block and Advanced folded",
        JSON.stringify(parts) === JSON.stringify(["Use a token instead", "Advanced"]) &&
          lines.includes("Check again") &&
          !lines.includes("GitHub connection"),
        lines,
      );
      // Where gh is sits in the folded Advanced, still mounted or not: its words are read off main's
      // status by `ghLocationValue`, so the check opens the fold to read them as drawn.
      await run.page.getByRole("button", { name: "Advanced" }).click();
      const where = await ghLocationValueText(run.page);
      run.observe("whereGhIs", where);
      run.check(
        "with the chosen stand-in running, Where gh is names its folder and file",
        where === "Runs …/gh/gh",
        where,
      );
      await run.page.getByRole("button", { name: "Advanced" }).click();
      await run.shot("settings-github");
      await run.page.keyboard.press("Escape");

      run.observe(
        "reviewPullRequestOpenedFromMenu",
        await clickMenu(run.app, ["File", "Review Pull Request…"]),
      );
      const dialog = run.page.getByRole("dialog");
      await dialog.waitFor();
      // With gh ready the start screen's queue is the reader's list, so the dialog draws no
      // inbox (`PullRequestDialog.tsx`), and asks GitHub for none.
      const dialogText = await dialog.innerText();
      run.observe(
        "dialogText",
        dialogText.split("\n").filter((line) => line !== ""),
      );
      run.check(
        "with gh ready, Review Pull Request… draws no inbox",
        !dialogText.includes("Waiting on your review"),
        dialogText,
      );
      const inboxAsked = run.standIn
        .calls()
        .filter((call) => call.argv?.join(" ").includes("/search/issues") === true).length;
      run.check("with gh ready, the inbox's search is never asked", inboxAsked === 0, inboxAsked);
      await run.shot("review-pull-request");
    },
  },

  "pr-session": {
    // GitHub's head is past the commit the review read, two commits on: the overview's pull
    // request block says so. The session is the fixture repository, not a worktree Review Pull
    // Request… made, so the callout offers no fetch.
    standIn: movedTable,
    settings: (standIn) => ({ ghPath: standIn.path }),
    argv: (fixtures) => [fixtures.prArtifact],
    run: async (run) => {
      await drivePullRequestSession(run, run.appHome);
    },
  },

  "cli-notice": {
    standIn: movedTable,
    settings: (standIn) => ({ ghPath: standIn.path }),
    argv: (fixtures) => [fixtures.prArtifact],
    setup: (_fixtures, appHome) => {
      rivalHome(appHome);
    },
    run: async (run) => {
      const notice = await drivePullRequestSession(run, run.appHome);
      run.check(
        "the notice names the rival at ~/.local/bin/rvw",
        notice.noticeText?.includes("Another rvw at ~/.local/bin/rvw answers first") === true,
        notice.noticeText,
      );
    },
  },

  "ssh-alias": {
    skip: (fixtures) => {
      const alias = githubSshAlias();
      if (alias === null) {
        return "no ssh alias for github.com on this machine";
      }
      fixtures.shared.set("sshAlias", alias);
      return null;
    },
    setup: (fixtures) => {
      const alias = fixtures.shared.get("sshAlias");
      git(fixtures.clone, "remote", "set-url", "origin", `git@${alias}:acme/aliased.git`);
    },
    // Back to the fixture repository, so no later scenario's locate asks ssh about the alias.
    teardown: (fixtures) => {
      git(fixtures.clone, "remote", "set-url", "origin", fixtures.repo.path);
    },
    settings: () => ({}),
    run: async (run) => {
      const alias = run.fixtures.shared.get("sshAlias");
      const resolved = sshHostname(alias);
      run.observe("sshResolvesAliasTo", resolved);
      run.check("ssh -G resolves the alias to github.com", resolved === "github.com", resolved);
      run.observe("cloneOrigin", git(run.fixtures.clone, "remote", "get-url", "origin"));
      const answer = await run.page.evaluate(
        (pullRequest) => window.reviewer.locatePullRequestCheckout({ pullRequest }),
        ALIAS_PR,
      );
      run.observe("locate", answer);
      const found =
        answer.ok && answer.value.kind === "found" ? answer.value.checkout.repo.path : null;
      run.check(
        `locate finds the alias checkout for ${ALIAS_PR.owner}/${ALIAS_PR.repo}#${ALIAS_PR.number}`,
        found !== null && realpathSync(found) === run.fixtures.clone,
        answer,
      );
      // The control: a repository no known checkout has a remote for is not found, so the find
      // above is the alias matching and not a locate that answers yes to anything.
      const control = await run.page.evaluate(
        (pullRequest) => window.reviewer.locatePullRequestCheckout({ pullRequest }),
        CONTROL_PR,
      );
      run.observe("locateControl", control);
      run.check(
        `locate does not find ${CONTROL_PR.owner}/${CONTROL_PR.repo}#${CONTROL_PR.number}`,
        control.ok && control.value.kind === "notFound",
        control,
      );
      await run.shot("start");
    },
  },

  "guided-file": {
    setup: (fixtures) => {
      const reviews = join(guidedRvwHome(fixtures), "reviews");
      mkdirSync(reviews, { recursive: true });
      writeFileSync(
        join(reviews, "guided-everything.reviewer.json"),
        readFileSync(GUIDED_ARTIFACT, "utf8"),
      );
      writeFileSync(
        join(reviews, "guided-title-only.reviewer.json"),
        readFileSync(GUIDED_TITLE_ONLY, "utf8"),
      );
    },
    rvwHome: guidedRvwHome,
    settings: () => ({ ghPath: "" }),
    run: async (run) => {
      const { page } = run;
      await page.getByText("No review to read?").first().waitFor();
      const row = page.getByRole("button", { name: new RegExp(GUIDED_TITLE, "u") });
      const listed = await until(async () => ((await row.count()) > 0 ? true : null));
      run.check("the start screen lists the guided build's file by its title", listed === true, {
        title: GUIDED_TITLE,
      });
      await run.shot("start");
      await row.first().click();

      const said = await leftOutLine(page);
      run.observe("leftOutLine", said);
      run.check(
        "the Summary says what this build left out of the file",
        said === GUIDED_LINE,
        said,
      );
      await run.shot("summary");

      // The Guide, `⇧O` from the Summary, is the page that draws every chapter.
      await page.keyboard.press("Shift+O");
      await page.locator('[data-doc-page="guide"]').waitFor();
      const overview = await textsShown(page, [...GUIDED_CHAPTERS, GUIDED_LEDE, "Not covered"]);
      run.observe("overviewShows", overview);
      run.check(
        "the Guide draws every chapter and the lede, read into its body",
        [...GUIDED_CHAPTERS, GUIDED_LEDE].every((text) => overview[text]),
        overview,
      );
      run.check(
        "the whole-file ranges' files are under Not covered",
        overview["Not covered"],
        overview,
      );
      await run.shot("guide");

      await page.getByRole("button", { name: /Start reviewing|Continue reviewing/u }).click();
      // Start reviewing opens the first chapter alone, and neither comment is on its file: one is
      // in chapter 2.1, the other on a file only a whole-file range covered, now under Not
      // covered. View all is the whole diff.
      await page.getByRole("button", { name: "View all" }).first().click();
      const comments = await until(async () => {
        const shown = await textsShown(page, GUIDED_COMMENTS);
        return Object.values(shown).every(Boolean) ? shown : null;
      });
      run.observe("diffShowsComments", comments);
      run.check("the diff draws both comments", comments !== null, comments);
      await run.shot("diff");

      // Quit and start again: the tab comes back from the session store, which is where the line
      // reads what was left out (the file is not read again).
      await run.relaunch();
      const reopened = await until(async () => {
        const line = run.page.locator("#summary-left-out");
        if ((await line.count()) > 0) {
          return (await line.innerText()).trim();
        }
        // The tab reopens where it was left, on the diff; `o` is the way back to the Summary.
        await run.page.keyboard.press("o");
        await run.page.waitForTimeout(300);
        return null;
      });
      run.observe("leftOutLineAfterRelaunch", reopened);
      run.check(
        "after the app is quit and started again, the Summary still says what was left out",
        reopened === GUIDED_LINE,
        reopened,
      );
      await run.shot("after-relaunch");

      // The bare-title file: its overview is left out whole, so it opens on the diff, and the
      // line has to be on screen without an overview to hold it.
      await run.page.getByRole("button", { name: "New tab", exact: true }).click();
      const titleOnlyRow = run.page.getByRole("button", { name: TITLE_ONLY_ROW });
      const titleOnlyListed = await until(async () =>
        (await titleOnlyRow.count()) === 1 ? true : null,
      );
      run.check(
        "the start screen lists the bare-title file by its range",
        titleOnlyListed === true,
      );
      await titleOnlyRow.click();
      const onRail = await leftOutLine(run.page, "rail-left-out");
      const onOverview = await run.page.locator("#summary-left-out").count();
      run.observe("titleOnlyRailLine", onRail);
      run.check(
        "a file whose overview was left out says so at the head of the rail, and only there",
        onRail === TITLE_ONLY_LINE && onOverview === 0,
        { onRail, onOverview },
      );
      await run.shot("title-only");

      await run.relaunch();
      const onRailAgain = await leftOutLine(run.page, "rail-left-out");
      run.observe("titleOnlyRailLineAfterRelaunch", onRailAgain);
      run.check(
        "after the app is quit and started again, the rail still says what was left out",
        onRailAgain === TITLE_ONLY_LINE,
        onRailAgain,
      );
      await run.shot("title-only-after-relaunch");
    },
  },

  "keys-and-menus": {
    standIn: movedTable,
    // First launch: no gh, so the inbox has nobody to ask about and says so with the link — and
    // asks GitHub nothing.
    settings: () => ({ ghPath: "" }),
    run: async (run) => {
      // The start screen: no review in front, so nothing to open on GitHub.
      await run.page.getByText("No review to read?").first().waitFor();
      const onStart = await menuItem(run.app, "open-pull-request-on-github");
      run.observe("menuItemOnStartScreen", onStart);
      run.check(
        "File ▸ Open Pull Request on GitHub is disabled on the start screen",
        onStart?.enabled === false,
        onStart,
      );

      run.observe(
        "reviewPullRequestOpenedFromMenu",
        await clickMenu(run.app, ["File", "Review Pull Request…"]),
      );
      const dialog = run.page.getByRole("dialog");
      await dialog.waitFor();
      const link = dialog.getByRole("button", { name: "Settings ▸ GitHub" });
      const linked = await link
        .first()
        .waitFor()
        .then(() => true)
        .catch(() => false);
      const sentence = linked
        ? await link
            .first()
            .evaluate((element) => element.parentElement?.textContent?.trim() ?? null)
        : null;
      run.observe("settingsLinkSentence", sentence);
      run.check("the dialog's sentence draws Settings ▸ GitHub as a link", linked, sentence);
      await run.shot("inbox-sentence");
      if (linked) {
        await link.first().click();
        const tab = run.page.getByRole("tab", { name: "GitHub" });
        const selected = await until(async () =>
          (await tab.count()) > 0 ? (await tab.getAttribute("aria-selected")) === "true" : null,
        );
        const settingsSentence = selected === true ? await connectionSentence(run) : null;
        run.observe("settingsAfterLink", { selected, connectionSentence: settingsSentence });
        run.check(
          "the link opens Settings on the GitHub tab",
          selected === true && settingsSentence !== null,
          { selected, settingsSentence },
        );
        await run.shot("settings-from-link");
      }

      // A review that names no pull request: the item stays disabled and `g` opens nothing.
      await run.relaunch({ argv: [run.fixtures.plainArtifact] });
      await run.page.getByRole("button", { name: "Review the diff" }).waitFor();
      const onPlain = await menuItem(run.app, "open-pull-request-on-github");
      run.observe("menuItemOnPlainReview", onPlain);
      run.check(
        "File ▸ Open Pull Request on GitHub is disabled on a review that names no pull request",
        onPlain?.enabled === false,
        onPlain,
      );
      await run.page.keyboard.press("g");
      // Nothing to wait for: the press either asks main at once or never does.
      await run.page.waitForTimeout(1500);
      const openedOnPlain = await recorded(run.app);
      run.check("g opens nothing there", openedOnPlain.opened.length === 0, openedOnPlain.opened);
      await run.shot("plain-review");

      // A review of the pull request, with the stand-in gh: ⇧G on the file j moves to.
      await run.relaunch({
        argv: [run.fixtures.prArtifact],
        settings: { ghPath: run.standIn.path },
      });
      await run.page.locator('section[aria-label^="Pull request "]').first().waitFor();
      const onPr = await menuItem(run.app, "open-pull-request-on-github");
      run.observe("menuItemOnPullRequestReview", onPr);
      run.check(
        "File ▸ Open Pull Request on GitHub is enabled on a review of a pull request",
        onPr?.enabled === true,
        onPr,
      );
      await run.page.keyboard.press("j");
      await run.page.waitForTimeout(500);
      await run.page.keyboard.press("Shift+G");
      const opened = await openedAfter(run.app, 0);
      run.observe("openedOnShiftG", opened);
      const files = ["retry.ts", "widget.ts"];
      const filesPage = `https://github.com/${PR.owner}/${PR.repo}/pull/${PR.number}/files`;
      const matched =
        files.find((path) => opened?.[0] === `${filesPage}#diff-${sha256Hex(path)}`) ?? null;
      run.observe("shiftGFile", matched);
      run.check(
        "⇧G asks the OS to open the focused file in the pull request's Files view",
        opened?.length === 1 && matched !== null,
        { opened, matched },
      );
      await run.shot("after-shift-g");
    },
  },

  ...GITHUB_SCENARIOS,
  ...COMMAND_SCENARIOS,
  ...WATCH_SCENARIOS,
  ...FORM_SCENARIOS,
  ...SUMMARY_SCENARIOS,
  ...TAB_SCENARIOS,
};

/** How long a process group a scenario let outlive the app is waited for once the app is gone. */
const OUTLIVE_WAIT_MS = 60_000;

// --- the reader's own state ------------------------------------------------------------------

/** What of the reader's own the app or the driver could touch, by the name its listing is filed
 * under: the app's userData and logs, the CLI's reviews, git's global config, the `rvw` a shell
 * finds first. */
function ownerPaths(home) {
  return {
    userdata: join(home, "Library", "Application Support", "Reviewer"),
    logs: join(home, "Library", "Logs", "Reviewer"),
    rvw: join(home, ".rvw"),
    gitconfig: join(home, ".gitconfig"),
    "localbin-rvw": join(home, ".local", "bin", "rvw"),
  };
}

/** `path` and everything under it as `mtime size path` lines, the path relative to its parent.
 * Stat only: nothing is opened, and a link is listed, not followed. */
function listing(path) {
  const parent = dirname(path);
  const lines = [];
  const walk = (at) => {
    let stat;
    try {
      stat = lstatSync(at);
    } catch {
      return;
    }
    const mtime = stat.mtime.toISOString().slice(0, 19);
    lines.push(`${mtime} ${stat.size} ${relative(parent, at)}`);
    if (stat.isDirectory()) {
      for (const name of readdirSync(at).toSorted()) {
        walk(join(at, name));
      }
    }
  };
  walk(path);
  return lines;
}

function listOwnerState(outDir, phase) {
  const listed = {};
  for (const [name, path] of Object.entries(ownerPaths(homedir()))) {
    listed[name] = listing(path);
    writeFileSync(join(outDir, `owner-${name}-${phase}.txt`), `${listed[name].join("\n")}\n`);
  }
  return listed;
}

/** Each listing's lines that are only before (`-`) or only after (`+`), in a `.diff` per name.
 * Answers the names whose listing changed. */
function diffOwnerState(outDir, before, after) {
  const changed = [];
  for (const name of Object.keys(before)) {
    const was = new Set(before[name]);
    const now = new Set(after[name]);
    const lines = [
      ...before[name].filter((line) => !now.has(line)).map((line) => `- ${line}`),
      ...after[name].filter((line) => !was.has(line)).map((line) => `+ ${line}`),
    ];
    writeFileSync(
      join(outDir, `owner-${name}.diff`),
      lines.length === 0 ? "" : `${lines.join("\n")}\n`,
    );
    if (lines.length > 0) {
      changed.push(name);
    }
  }
  return changed;
}

// --- the run ---------------------------------------------------------------------------------

/** A stand-in run as the evidence keeps it: argv, and stdin parsed when it is JSON. */
function callForEvidence(call) {
  if (!Array.isArray(call.argv)) {
    return call;
  }
  let stdin = call.stdin;
  try {
    stdin = stdin === null ? null : JSON.parse(stdin);
  } catch {
    // Not JSON: kept as the text it was.
  }
  return { argv: call.argv, stdin };
}

/** The one-line console word for a report. */
function verdict(report) {
  if (report.skipped !== null) {
    return "skip";
  }
  return report.passed ? "pass" : "FAIL";
}

async function runScenario(name, scenario, fixtures, outDir) {
  const started = Date.now();
  const report = {
    scenario: name,
    ran: false,
    skipped: null,
    reason: null,
    passed: false,
    checks: [],
    observed: {},
    userData: null,
    launches: 0,
    openExternal: [],
    blockedGitHubRequests: [],
    unexpectedBlocked: [],
    ghCalls: [],
    ghLeftRunning: [],
    dialogs: [],
    leftRunning: [],
    outlived: [],
    consoleErrors: [],
    screenshots: [],
    clipboard: null,
    quits: [],
    durationMs: 0,
  };
  const writeReport = () => {
    report.durationMs = Date.now() - started;
    writeFileSync(join(outDir, `${name}.json`), `${JSON.stringify(report, null, 2)}\n`);
  };
  report.skipped = scenario.skip?.(fixtures) ?? null;
  if (report.skipped !== null) {
    writeReport();
    return report;
  }
  const log = [];
  const home = mkdtempSync(join(fixtures.scratch, `${name}-`));
  // The HOME the app runs with: the scenario's own, empty unless its setup puts something there.
  const appHome = join(home, "home");
  mkdirSync(appHome, { recursive: true });
  let standIn = null;
  let current = null;
  let clipboardHeld = null;
  /** Process groups the scenario said are meant to outlive the app (`letOutlive`): every one
   * waited for at the end, and each in the report with whether it ended. */
  const outliving = new Set();

  const check = (label, pass, saw) => {
    report.checks.push({ check: label, pass, saw });
  };
  /** Quit the app, and hold that nothing it started outlives it but the groups `letOutlive`
   * named: every process under it just before the quit, by `ps`, must be gone once its helpers'
   * grace is over (`stillAlive`). A process the app starts between that listing and its exit is
   * not seen. Answers when the app was gone. */
  const close = async () => {
    if (current === null) {
      return null;
    }
    const { app } = current;
    current = null;
    if (clipboardHeld !== null) {
      report.clipboard = await releaseClipboard(app, clipboardHeld).catch((error) => ({
        restored: false,
        error: String(error),
      }));
    }
    try {
      const seen = await recorded(app);
      report.openExternal.push(...seen.opened);
      report.blockedGitHubRequests.push(...seen.blocked);
      report.dialogs.push(...seen.dialogs);
    } catch {
      // The app is already gone; its recorders went with it, and `reason` says why.
    }
    const pid = app.process().pid;
    const under = pid === undefined ? [] : descendants(pid);
    const quitted = await quit(app);
    const exitedAt = Date.now();
    report.quits.push(quitted);
    report.leftRunning.push(
      ...(await stillAlive(under.filter((entry) => !outliving.has(entry.pgid)))),
    );
    return exitedAt;
  };

  try {
    await scenario.setup?.(fixtures, appHome);
    standIn =
      scenario.standIn === undefined
        ? null
        : makeStandIn(join(home, "gh"), scenario.standIn(fixtures));
    const userData = scenario.userData?.(fixtures) ?? join(home, "userData");
    const env = { HOME: appHome, SHELL: "/bin/sh", ...scenario.env?.(fixtures) };
    const open = async ({ settings, argv }) => {
      const launched = await launch({
        userData,
        rvwHome: scenario.rvwHome?.(fixtures) ?? fixtures.rvwHome,
        settings,
        argv,
        env,
        log,
      });
      current = launched;
      report.launches += 1;
      report.userData = launched.where.userData;
      launched.page.on("console", (message) => {
        if (message.type() === "error") {
          report.consoleErrors.push(message.text());
        }
      });
      if (scenario.clipboard === true) {
        if (clipboardHeld === null) {
          clipboardHeld = await holdClipboard(launched);
        } else {
          await keepHolding(clipboardHeld, launched);
        }
      }
    };
    await open({
      settings: scenario.settings(standIn, fixtures),
      argv: scenario.argv?.(fixtures) ?? [],
    });
    report.ran = true;
    const run = {
      get app() {
        return current.app;
      },
      get page() {
        return current.page;
      },
      get where() {
        return current.where;
      },
      fixtures,
      home,
      appHome,
      standIn,
      observe: (key, value) => {
        report.observed[key] = value;
      },
      check,
      shot: async (label) => {
        const file = `${name}-${label}.png`;
        // Taken with the pointer at rest on nothing and no tooltip open (`restPointer`), then once
        // nothing is moving (`settle`): a shot mid-fade showed two dialogs at once, one
        // mid-transition a tab or a chevron in the state it was leaving, and one the tooltip of
        // the button the pointer had last clicked.
        const rested = await restPointer(current.page);
        if (rested !== true) {
          check(`no tooltip in the ${label} screenshot`, false, rested);
        }
        const settled = await settle(current.page);
        if (settled !== true) {
          check(`the screen settled before the ${label} screenshot`, false, settled);
        }
        await current.page.screenshot({ path: join(outDir, file) });
        report.screenshots.push(file);
      },
      /** Keep `text` beside the report as `<scenario>-<label>`: what an agent would be handed (a
       * copied prompt, a history file), for a person to read as it was. */
      saveText: (label, text) => {
        writeFileSync(join(outDir, `${name}-${label}`), text);
      },
      /** What the app last copied: off the clipboard, or from the window when the clipboard is
       * held untouched (`holdClipboard`). */
      copiedText: () => copiedText(current, clipboardHeld),
      /** Whether the system clipboard holds `text` now (`clipboardHolds`): null when it is held
       * untouched. */
      clipboardHolds: (text) => clipboardHolds(current, clipboardHeld, text),
      /** Quit this app and start it again on the same userData. */
      relaunch: async ({ argv = [], settings } = {}) => {
        await close();
        await open({ settings, argv });
      },
      /** Quit this app and leave it quit; `relaunch` starts it again. Answers when it was gone. */
      quit: () => close(),
      /** The process group `pgid` is meant to outlive the app: the leak check spares it, and the
       * driver waits for it to end instead (`OUTLIVE_WAIT_MS`). */
      letOutlive: (pgid) => {
        outliving.add(pgid);
      },
    };
    await scenario.run(run);
  } catch (error) {
    report.reason = error instanceof Error ? (error.stack ?? error.message) : String(error);
    if (error?.quit !== undefined) {
      // A launch that failed after Electron started quit its app itself.
      report.quits.push(error.quit);
    }
    if (current !== null) {
      // What was on screen when it stopped, which is most of what a reader of the JSON needs.
      const file = `${name}-at-failure.png`;
      await current.page
        .screenshot({ path: join(outDir, file) })
        .then(() => report.screenshots.push(file))
        .catch(() => {});
    }
  } finally {
    await close();
    for (const pgid of outliving) {
      const waited = Date.now();
      const ended = (await until(() => !isGroupAlive(pgid), OUTLIVE_WAIT_MS)) === true;
      report.outlived.push({ pgid, ended, waitedMs: Date.now() - waited });
    }
    try {
      scenario.teardown?.(fixtures);
    } catch (error) {
      report.reason ??= `teardown: ${String(error)}`;
    }
    if (standIn !== null) {
      const calls = standIn.calls();
      report.ghCalls = calls.map((call) => (Array.isArray(call.argv) ? call.argv : call));
      report.ghLeftRunning = survivors(calls);
      checkGhCalls(check, auditGhCalls(calls));
      const homes = standIn.environments().map((env) => env["HOME"] ?? null);
      if (homes.length > 0) {
        // The value is the scenario's scratch directory, so naming it in the report is safe; the
        // rest of each environment stays out of the evidence.
        check(
          "every gh the app ran had the scenario's scratch HOME",
          homes.every((value) => value === appHome),
          { runs: homes.length, scratchHome: appHome },
        );
      }
      writeFileSync(
        join(outDir, `${name}.gh-calls.json`),
        `${JSON.stringify(
          calls.map((call) => callForEvidence(call)),
          null,
          2,
        )}\n`,
      );
    }
  }
  // A scenario that has the app ask GitHub on purpose names what it expects to be blocked, and
  // checks for it itself; anything else blocked fails it.
  report.unexpectedBlocked = report.blockedGitHubRequests.filter(
    (url) => scenario.blocked?.(url) !== true,
  );
  report.passed =
    report.ran &&
    report.reason === null &&
    report.checks.length > 0 &&
    report.checks.every((entry) => entry.pass) &&
    report.unexpectedBlocked.length === 0 &&
    report.ghLeftRunning.length === 0 &&
    report.leftRunning.length === 0 &&
    report.outlived.every((entry) => entry.ended) &&
    report.quits.every((entry) => !entry.forced) &&
    (report.clipboard === null ||
      report.clipboard.mode === "untouched" ||
      report.clipboard.restored === true);
  writeReport();
  writeFileSync(join(outDir, `${name}.main.log`), log.join(""));
  return report;
}

async function main(argv) {
  const keep = argv.includes("--keep");
  const [outArg, ...names] = argv.filter((arg) => arg !== "--keep");
  const unknown = names.filter((name) => !Object.hasOwn(SCENARIOS, name));
  if (outArg === undefined || names.length === 0 || unknown.length > 0) {
    console.error(
      `usage: node scripts/app-drive.mjs <outDir> [--keep] <${Object.keys(SCENARIOS).join("|")}>...`,
    );
    if (unknown.length > 0) {
      console.error(`unknown scenario: ${unknown.join(", ")}`);
    }
    return 2;
  }
  if (!existsSync(MAIN_ENTRY)) {
    console.error(`${MAIN_ENTRY} is missing: run \`bun run build\` first.`);
    return 2;
  }
  const outDir = resolve(outArg);
  mkdirSync(outDir, { recursive: true });
  const ownerBefore = listOwnerState(outDir, "before");
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), "rvw-drive-")));
  try {
    const fixtures = buildFixtures(scratch);
    // Kept in the form `rvw emit` wrote it, a `.reviewer` folder by default, a file if asked.
    const prForm = /\.reviewer\/?$/u.test(fixtures.prArtifact) ? ".reviewer" : ".reviewer.json";
    cpSync(fixtures.prArtifact, join(outDir, `pr-session${prForm}`), { recursive: true });
    let failed = 0;
    for (const name of names) {
      const report = await runScenario(name, SCENARIOS[name], fixtures, outDir);
      if (!report.passed && report.skipped === null) {
        failed += 1;
      }
      const why = report.skipped === null ? "" : `: ${report.skipped}`;
      console.log(`${verdict(report)} ${name}${why} (${report.durationMs} ms)`);
    }
    return failed === 0 ? 0 : 1;
  } finally {
    if (keep) {
      console.log(`scratch kept at ${scratch}`);
    } else {
      rmSync(scratch, { recursive: true, force: true });
    }
    // Reported, not failed on: the reader's own Reviewer may be running and writing its userData
    // while the driver runs, which the listing cannot tell from the driver's doing.
    const changed = diffOwnerState(outDir, ownerBefore, listOwnerState(outDir, "after"));
    console.log(
      changed.length === 0
        ? "the reader's state is unchanged (owner-*.diff are empty)"
        : `the reader's state CHANGED: ${changed.map((name) => `owner-${name}.diff`).join(", ")}`,
    );
  }
}

process.exitCode = await main(process.argv.slice(2));
