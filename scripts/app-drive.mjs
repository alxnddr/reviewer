import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { _electron } from "playwright";

// Drives the built app — main process, IPC, real git, the real spawn path for `gh` — through
// named scenarios, so a change to the GitHub features can be seen working in the app itself and
// not only in the browser preview, which has no main process.
//
//   bun run build && node scripts/app-drive.mjs <outDir> <scenario>...
//
// Each scenario launches its own app, saves `<scenario>-*.png` and `<scenario>.json` (what it
// saw: texts, the status main answered, the URLs the app asked the OS to open, every `gh` command
// line, any request to GitHub it blocked) plus `<scenario>.main.log` (main's stdout and stderr),
// closes the app and checks that neither it nor any `gh` it ran is still alive. A scenario that
// cannot run says why in its JSON; `passed` is true only for checks it saw pass. Exit 0 when every
// scenario passed, 1 when one did not, 2 when the driver itself could not start.
//
//   no-gh       no gh anywhere and `ghPath` empty: what Settings ▸ GitHub's connection sentence
//               says (read by its id; missing fails), and what `github:status` answers
//               (`gh: missing`).
//   gh-ready    `ghPath` names a stand-in gh signed in as `octocat`: the status reads ready with
//               that login, the connection sentence names it, and Review Pull Request…'s inbox
//               lists the rows gh served, one of them in a private repository.
//   pr-session  a review emitted by the real CLI with `--pr acme/widget#42`, opened the way
//               `rvw open` opens one (on the app's argv): the overview, its line saying the pull
//               request's head moved two commits past the reviewed one (the stand-in serves the
//               pull request and the compare), the CLI notice — when this machine has one up —
//               not overlapping the identity line, the tab, the rail's bar, File ▸ Open Pull
//               Request on GitHub enabled, and the URL `g` asks the OS to open.
//   ssh-alias   a checkout whose origin is `git@github.com-alxnddr:alxnddr/reviewer.git`: the
//               app's locate for `alxnddr/reviewer#1` finds it, by asking `/usr/bin/ssh -G` what
//               the alias stands for (ssh reads its config and connects to nothing).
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
// `shell.openExternal` is replaced in main by a recorder, so no browser opens either. The
// scenarios are chosen so none should try: no GitHub username is set where gh is not ready
// (the inbox would search anonymously) and no comment carries a `postable` (the diff check would
// ask GitHub).
//
// **Nothing touches the reader's state.** Each launch gets its own scratch userData through
// Electron's own `--user-data-dir`, which an unpackaged run honours after `app.setName` — every
// store, progress record, worktree, Chromium cache and the single-instance lock move with it —
// and the driver checks `app.getPath("userData")` before it does anything, closing the app if it
// is not the scratch one. `RVW_HOME` points the CLI's reviews directory, and the app's recents,
// at a scratch directory too. The one path neither moves is `app.getPath("logs")`
// (`~/Library/Logs/Reviewer`), written only if main crashes. Everything scratch is under one temp
// directory, removed at the end; `--keep` leaves it and prints where.

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const MAIN_ENTRY = join(ROOT, "out", "main", "index.js");
const STAND_IN_SCRIPT = join(ROOT, "src", "main", "github", "gh-stand-in.mjs");
/** The Electron binary the app runs on in development: what `require("electron")` answers. */
const ELECTRON = createRequire(import.meta.url)("electron");

/** Chromium's resolver refuses these names, so nothing is sent to them however it is asked. */
const RESOLVER_RULES = [
  "MAP github.com ~NOTFOUND",
  "MAP *.github.com ~NOTFOUND",
  "MAP *.githubusercontent.com ~NOTFOUND",
].join(", ");
/** Main's session cancels and records a request to these before it resolves anything. */
const GITHUB_URL_PATTERNS = [
  "*://github.com/*",
  "*://*.github.com/*",
  "*://*.githubusercontent.com/*",
];

const STAND_IN_LOGIN = "octocat";
const STAND_IN_VERSION = "2.106.1";
const PR = { host: "github.com", owner: "acme", repo: "widget", number: 42 };
const ALIAS_REMOTE = "git@github.com-alxnddr:alxnddr/reviewer.git";
const ALIAS_PR = { host: "github.com", owner: "alxnddr", repo: "reviewer", number: 1 };
const CONTROL_PR = { host: "github.com", owner: "alxnddr", repo: "elsewhere", number: 1 };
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

const STEP_TIMEOUT_MS = 15_000;
const QUIT_TIMEOUT_MS = 10_000;
const POLL_MS = 100;

/** git as the fixtures are built: none of the reader's config, a fixed identity. */
const FIXTURE_GIT_ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_SYSTEM: "/dev/null",
  GIT_AUTHOR_NAME: "Fixture",
  GIT_AUTHOR_EMAIL: "fixture@example.invalid",
  GIT_COMMITTER_NAME: "Fixture",
  GIT_COMMITTER_EMAIL: "fixture@example.invalid",
};

// --- fixtures --------------------------------------------------------------------------------

function git(cwd, ...args) {
  return execFileSync("git", args, { cwd, env: FIXTURE_GIT_ENV, encoding: "utf8" }).trim();
}

/** A repository with `main` (one commit) and `feature` (one more), and both shas. */
function makeRepo(path) {
  mkdirSync(path, { recursive: true });
  git(path, "init", "-q", "-b", "main");
  writeFileSync(
    join(path, "widget.ts"),
    [
      "export async function loadWidget(id: string): Promise<Response> {",
      "  return fetch(`/widgets/${id}`);",
      "}",
      "",
    ].join("\n"),
  );
  git(path, "add", ".");
  git(path, "commit", "-q", "-m", "widget: load one");
  const base = git(path, "rev-parse", "HEAD");
  git(path, "checkout", "-q", "-b", "feature");
  writeFileSync(
    join(path, "widget.ts"),
    [
      'import { withRetry } from "./retry";',
      "",
      "export async function loadWidget(id: string): Promise<Response> {",
      "  return withRetry(() => fetch(`/widgets/${id}`), 3);",
      "}",
      "",
    ].join("\n"),
  );
  writeFileSync(
    join(path, "retry.ts"),
    [
      "export async function withRetry<T>(task: () => Promise<T>, tries: number): Promise<T> {",
      "  for (let attempt = 1; ; attempt += 1) {",
      "    try {",
      "      return await task();",
      "    } catch (error) {",
      "      if (attempt >= tries) throw error;",
      "    }",
      "  }",
      "}",
      "",
    ].join("\n"),
  );
  git(path, "add", ".");
  git(path, "commit", "-q", "-m", "widget: retry the fetch");
  const head = git(path, "rev-parse", "HEAD");
  return { path, base, head };
}

/** No comment carries a `postable`: one would send the app to GitHub for its diff check. */
const DRAFT = {
  overview: {
    title: "Retry the widget fetch",
    body: "The fetch now goes through `withRetry`, three tries before it gives up.",
  },
  comments: [
    {
      file: "retry.ts",
      side: "additions",
      startLine: 6,
      endLine: 6,
      body: "Every error is retried, a 404 included; only a network failure is worth another try.",
    },
  ],
  layers: [
    {
      label: "The retry",
      summary: "The helper, then its one caller.",
      ranges: [
        { file: "retry.ts", side: "additions", startLine: 1, endLine: 9 },
        { file: "widget.ts", side: "additions", startLine: 1, endLine: 4 },
      ],
    },
  ],
};

/** `rvw emit` from source, into `rvwHome`'s reviews, opening nothing. Answers the artifact path. */
function emitReview(scratch, rvwHome, repo, extra) {
  const draft = join(scratch, `draft-${Date.now()}.json`);
  writeFileSync(draft, JSON.stringify(DRAFT));
  const result = spawnSync(
    "bun",
    [
      join(ROOT, "cli", "index.ts"),
      "emit",
      "--repo",
      repo.path,
      "--base",
      repo.base,
      "--head",
      repo.head,
      "--draft",
      draft,
      "--no-open",
      "--json",
      ...extra,
    ],
    { cwd: repo.path, env: { ...FIXTURE_GIT_ENV, RVW_HOME: rvwHome }, encoding: "utf8" },
  );
  if (result.status !== 0) {
    throw new Error(`rvw emit exited ${result.status}: ${result.stderr}`);
  }
  const reviews = join(rvwHome, "reviews");
  const written = JSON.parse(result.stdout);
  const path = typeof written.out === "string" ? written.out : null;
  if (path === null || !path.startsWith(reviews)) {
    throw new Error(`rvw emit wrote somewhere unexpected: ${result.stdout}`);
  }
  return path;
}

/** The URL path and query `client.ts` builds for the inbox search, which the stand-in keys on. */
function inboxEndpoint(reviewer) {
  const url = new URL("/search/issues", "https://api.github.com");
  url.searchParams.set("q", `is:pr is:open archived:false review-requested:${reviewer}`);
  url.searchParams.set("sort", "updated");
  url.searchParams.set("order", "desc");
  url.searchParams.set("per_page", "50");
  return `${url.pathname}${url.search}`;
}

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

/** A gh for `ghPath`: the stand-in behind a launcher in `dir`, answering from `table`.
 * `gh-fixture.ts` writes the same launcher, with one difference: this one also sets
 * `GH_CONFIG_DIR`, because the app hands gh the one the reader's login shell exports, if any, and
 * the stand-in keeps its table and its record of calls there — on this machine that would be the
 * reader's real gh configuration directory. */
function makeStandIn(dir, table) {
  mkdirSync(dir, { recursive: true });
  const path = join(dir, "gh");
  writeFileSync(
    path,
    `#!/bin/sh\nGH_CONFIG_DIR='${dir}' RVW_STAND_IN_HOME='${dir}' exec '${process.execPath}' '${STAND_IN_SCRIPT}' "$@"\n`,
  );
  chmodSync(path, 0o755);
  writeFileSync(join(dir, "rvw-stand-in.json"), JSON.stringify(table));
  return {
    path,
    /** argv and pid of every run, in order. The environment it recorded stays behind: it is the
     * reader's login shell's, and nothing a scenario reports needs it. */
    calls: () => {
      const file = join(dir, "rvw-stand-in-calls.jsonl");
      if (!existsSync(file)) {
        return [];
      }
      return readFileSync(file, "utf8")
        .split("\n")
        .filter((line) => line !== "")
        .map((line) => JSON.parse(line))
        .map((record) =>
          Array.isArray(record.argv)
            ? { argv: record.argv, pid: record.pid }
            : { hanging: record.hanging },
        );
    },
  };
}

/** GitHub's head in the pr-session scenario: a commit past the one the review read. */
const MOVED_HEAD = "e".repeat(40);

/** A stand-in answer of JSON with GitHub's content type. */
function jsonAnswer(body) {
  return {
    status: 200,
    headers: { "content-type": "application/json; charset=utf-8" },
    body: JSON.stringify(body),
  };
}

/** `GET /repos/acme/widget/pulls/42`, trimmed to what main reads: open, by mira, from `feature`
 * into `main`, its head at `MOVED_HEAD`. */
function pullRequestJson(baseSha) {
  return {
    number: PR.number,
    state: "open",
    title: "Retry the widget fetch",
    user: { login: "mira" },
    draft: false,
    merged: false,
    merged_at: null,
    closed_at: null,
    body: "",
    additions: 12,
    deletions: 1,
    changed_files: 2,
    head: { label: `${PR.owner}:feature`, ref: "feature", sha: MOVED_HEAD },
    base: { label: `${PR.owner}:main`, ref: "main", sha: baseSha },
  };
}

function signedInTable(api) {
  return {
    version: STAND_IN_VERSION,
    auth: {
      hosts: {
        "github.com": [
          {
            state: "success",
            error: "",
            active: true,
            host: "github.com",
            login: STAND_IN_LOGIN,
            tokenSource: "keyring",
            scopes: "gist, read:org, repo",
            gitProtocol: "https",
          },
        ],
      },
    },
    api,
  };
}

function buildFixtures(scratch) {
  const rvwHome = join(scratch, "rvw-home");
  const repo = makeRepo(join(scratch, "widget"));
  const prArtifact = emitReview(scratch, rvwHome, repo, ["--pr", "acme/widget#42"]);

  // A clone whose origin is an ssh host alias — the URL is set, never fetched. A review of it in
  // the scratch reviews directory is how the app comes to know the checkout (recents).
  const clone = join(scratch, "alias-clone");
  git(scratch, "clone", "-q", repo.path, clone);
  git(clone, "remote", "set-url", "origin", ALIAS_REMOTE);
  emitReview(scratch, rvwHome, { ...repo, path: clone }, []);

  return { scratch, rvwHome, repo, prArtifact, clone: realpathSync(clone) };
}

// --- the app ---------------------------------------------------------------------------------

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function until(read, timeoutMs = STEP_TIMEOUT_MS) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (value !== null && value !== undefined && value !== false) {
      return value;
    }
    if (Date.now() > deadline) {
      return null;
    }
    await new Promise((done) => {
      setTimeout(done, POLL_MS);
    });
  }
}

/** The environment the app starts with: this one, minus what would change how it runs. */
function appEnv(rvwHome) {
  const env = { ...process.env, RVW_HOME: rvwHome };
  for (const name of [
    "ELECTRON_RENDERER_URL",
    "ELECTRON_RUN_AS_NODE",
    "NODE_OPTIONS",
    "GITHUB_TOKEN",
    "GH_TOKEN",
  ]) {
    delete env[name];
  }
  return env;
}

/** Launch against a fresh userData seeded with `settings`, with the recorders installed. */
async function launch({ userData, rvwHome, settings, argv, log }) {
  mkdirSync(userData, { recursive: true });
  writeFileSync(join(userData, "settings.json"), JSON.stringify({ onboarded: true, ...settings }));
  const app = await _electron.launch({
    executablePath: ELECTRON,
    args: [ROOT, `--user-data-dir=${userData}`, `--host-resolver-rules=${RESOLVER_RULES}`, ...argv],
    cwd: ROOT,
    env: appEnv(rvwHome),
    timeout: 30_000,
  });
  const child = app.process();
  child.stdout?.on("data", (chunk) => log.push(String(chunk)));
  child.stderr?.on("data", (chunk) => log.push(String(chunk)));

  const where = await app.evaluate(({ app: electronApp }) => ({
    userData: electronApp.getPath("userData"),
    sessionData: electronApp.getPath("sessionData"),
    packaged: electronApp.isPackaged,
  }));
  const scratchUserData = realpathSync(userData);
  if (
    realpathSync(where.userData) !== scratchUserData ||
    realpathSync(where.sessionData) !== scratchUserData
  ) {
    await quit(app);
    throw new Error(`the app is not on the scratch userData: ${JSON.stringify(where)}`);
  }

  await app.evaluate(({ shell, session }, patterns) => {
    const rig = { opened: [], blocked: [] };
    globalThis.rig = rig;
    shell.openExternal = (url) => {
      rig.opened.push(url);
      return Promise.resolve();
    };
    session.defaultSession.webRequest.onBeforeRequest({ urls: patterns }, (details, callback) => {
      rig.blocked.push(details.url);
      callback({ cancel: true });
    });
  }, GITHUB_URL_PATTERNS);

  const page = await app.firstWindow();
  page.setDefaultTimeout(STEP_TIMEOUT_MS);
  await page.waitForFunction(
    () =>
      window.reviewer !== undefined &&
      (document.getElementById("root")?.childElementCount ?? 0) > 0,
  );
  return { app, page, where };
}

function recorded(app) {
  return app.evaluate(() => ({
    opened: [...globalThis.rig.opened],
    blocked: [...globalThis.rig.blocked],
  }));
}

/** Quit, then make sure the process is gone: SIGKILL if it outlives the grace. */
async function quit(app) {
  const child = app.process();
  const exited = new Promise((done) => {
    if (child.exitCode !== null || child.signalCode !== null) {
      done(true);
      return;
    }
    child.once("exit", () => done(true));
  });
  await Promise.race([
    app.close().catch(() => {}),
    new Promise((done) => {
      setTimeout(done, QUIT_TIMEOUT_MS);
    }),
  ]);
  const clean = await Promise.race([
    exited,
    new Promise((done) => {
      setTimeout(() => done(false), QUIT_TIMEOUT_MS);
    }),
  ]);
  if (!clean && child.pid !== undefined && isAlive(child.pid)) {
    child.kill("SIGKILL");
    return { pid: child.pid, forced: true };
  }
  return { pid: child.pid ?? null, forced: false };
}

/** Click a menu item by its label path in main's application menu, as the reader would. */
function clickMenu(app, path) {
  return app.evaluate(({ Menu }, labels) => {
    let items = Menu.getApplicationMenu()?.items ?? [];
    let item = null;
    for (const label of labels) {
      item = items.find((candidate) => candidate.label === label) ?? null;
      items = item?.submenu?.items ?? [];
    }
    if (item === null || !item.enabled) {
      return false;
    }
    item.click();
    return true;
  }, path);
}

// --- scenarios -------------------------------------------------------------------------------

/** The id Settings ▸ GitHub gives its connection sentence (`GitHubConnection.tsx`). */
const CONNECTION_SENTENCE_ID = "github-connection-sentence";

/** What the connection sentence says while main has not yet said how it reaches GitHub. */
const CONNECTION_PENDING = "Finding out how Reviewer reaches GitHub…";

/** Settings ▸ GitHub, opened through the app menu: the panel's text, and the connection sentence
 * once main has answered, or null when no sentence is drawn. Read by id with `getElementById` —
 * never `querySelector("#" + id)`, the rule the app holds itself to. */
async function readGitHubSettings(run) {
  const opened = await clickMenu(run.app, ["Reviewer", "Settings…"]);
  run.observe("settingsOpenedFromMenu", opened);
  await run.page.getByRole("tab", { name: "GitHub" }).click();
  const panel = run.page.getByRole("tabpanel");
  await panel.waitFor();
  const sentence = await until(() =>
    run.page.evaluate(
      ([id, pending]) => {
        const text = document.getElementById(id)?.textContent?.trim() ?? null;
        return text === pending ? null : text;
      },
      [CONNECTION_SENTENCE_ID, CONNECTION_PENDING],
    ),
  );
  const text = await panel.innerText();
  const lines = text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
  run.observe("settingsGitHubText", lines);
  return sentence;
}

function bridgeStatus(page) {
  return page.evaluate(() => window.reviewer.getGitHubStatus());
}

const SCENARIOS = {
  "no-gh": {
    settings: () => ({ ghPath: "" }),
    run: async (run) => {
      const status = await bridgeStatus(run.page);
      run.observe("githubStatus", status);
      run.check("github:status says gh is missing", status.gh.kind === "missing", status.gh);
      const sentence = await readGitHubSettings(run);
      run.observe("connectionSentence", sentence);
      run.check("Settings ▸ GitHub draws the connection sentence", sentence !== null, sentence);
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
      }),
    // The username is set because at this commit the dialog asks for the inbox only with one;
    // with gh ready main asks `@me` through gh whatever it says.
    settings: (standIn) => ({ ghPath: standIn.path, githubUsername: STAND_IN_LOGIN }),
    run: async (run) => {
      const status = await bridgeStatus(run.page);
      run.observe("githubStatus", status);
      run.check(
        `github:status says gh is ready as ${STAND_IN_LOGIN}`,
        status.gh.kind === "ready" && status.gh.login === STAND_IN_LOGIN,
        status.gh,
      );
      const sentence = await readGitHubSettings(run);
      run.observe("connectionSentence", sentence);
      run.check(
        `Settings ▸ GitHub names ${STAND_IN_LOGIN}`,
        sentence?.includes(STAND_IN_LOGIN) === true,
        sentence,
      );
      await run.shot("settings-github");
      await run.page.keyboard.press("Escape");

      run.observe(
        "reviewPullRequestOpenedFromMenu",
        await clickMenu(run.app, ["File", "Review Pull Request…"]),
      );
      const dialog = run.page.getByRole("dialog");
      await dialog.waitFor();
      const privateRow = INBOX_ROWS[1];
      const privateLabel = `${privateRow.owner}/${privateRow.repo}#${privateRow.number}`;
      const listed = await until(async () => {
        const rows = await dialog.locator("li").allInnerTexts();
        return rows.some((row) => row.includes(privateLabel)) ? rows : null;
      });
      const rows = listed ?? (await dialog.locator("li").allInnerTexts());
      run.observe(
        "inboxRows",
        rows.map((row) => row.split("\n").map((line) => line.trim())),
      );
      run.observe(
        "dialogText",
        (await dialog.innerText()).split("\n").filter((line) => line !== ""),
      );
      run.check(`the inbox lists the private ${privateLabel}`, listed !== null, rows);
      await run.shot("review-pull-request");
    },
  },

  "pr-session": {
    // GitHub's head is past the commit the review read, two commits on: the overview's identity
    // block says so. The session is the fixture repository, not a worktree Review Pull Request…
    // made, so the line offers no fetch.
    standIn: (fixtures) =>
      signedInTable({
        [`GET /repos/${PR.owner}/${PR.repo}/pulls/${PR.number}`]: [
          jsonAnswer(pullRequestJson(fixtures.repo.base)),
        ],
        [`GET /repos/${PR.owner}/${PR.repo}/compare/${fixtures.repo.head}...${MOVED_HEAD}?per_page=1`]:
          [jsonAnswer({ status: "ahead", ahead_by: 2, behind_by: 0, commits: [], files: [] })],
      }),
    settings: (standIn) => ({ ghPath: standIn.path }),
    argv: (fixtures) => [fixtures.prArtifact],
    run: async (run) => {
      const identity = run.page.locator('section[aria-label^="Pull request "]');
      const shown = await identity
        .first()
        .waitFor()
        .then(() => true)
        .catch(() => false);
      const overviewName = shown ? await identity.first().getAttribute("aria-label") : null;
      run.observe("overviewIdentity", shown ? await identity.first().innerText() : null);
      run.check(
        "the overview names acme/widget #42",
        overviewName === "Pull request acme/widget #42",
        overviewName,
      );
      const movedText = await until(async () => {
        const text = shown ? await identity.first().innerText() : "";
        return text.includes("since this review") ? text : null;
      });
      run.observe("overviewIdentityMoved", movedText);
      run.check(
        "the identity block says mira pushed 2 commits since this review, and offers no fetch",
        movedText?.includes("mira pushed 2 commits since this review.") === true &&
          !movedText.includes("Fetch new commits"),
        movedText,
      );

      // The CLI notice, when this machine has one up, takes its own height above the identity
      // block's first line instead of lying over it.
      const boxes = await run.page.evaluate(() => {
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
        return {
          notice: box(document.getElementById("cli-notice")),
          identityLine: box(section?.firstElementChild),
        };
      });
      run.observe("cliNoticeAndIdentityBoxes", boxes);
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
      run.check("the rail's bar leads with #42", railLabel !== null, railLabel);

      const menuItem = await run.app.evaluate(({ Menu }) => {
        const item = Menu.getApplicationMenu()?.getMenuItemById("open-pull-request-on-github");
        return item ? { label: item.label, enabled: item.enabled } : null;
      });
      run.observe("openPullRequestMenuItem", menuItem);
      run.check(
        "File ▸ Open Pull Request on GitHub is enabled",
        menuItem?.enabled === true,
        menuItem,
      );

      await run.page.keyboard.press("g");
      const opened = await until(async () => {
        const seen = await recorded(run.app);
        return seen.opened.length > 0 ? seen.opened : null;
      });
      run.observe("openedOnG", opened);
      const expected = `https://github.com/${PR.owner}/${PR.repo}/pull/${PR.number}`;
      run.check(`g asks the OS to open ${expected}`, opened?.[0] === expected, opened);
      await run.shot("after-g");
    },
  },

  "ssh-alias": {
    settings: () => ({}),
    run: async (run) => {
      const ssh = spawnSync("/usr/bin/ssh", ["-G", "github.com-alxnddr"], { encoding: "utf8" });
      const hostname =
        ssh.status === 0 ? (/^hostname (.+)$/mu.exec(ssh.stdout)?.[1]?.trim() ?? null) : null;
      run.observe("sshResolvesAliasTo", hostname);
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
};

// --- the run ---------------------------------------------------------------------------------

async function runScenario(name, scenario, fixtures, outDir) {
  const started = Date.now();
  const report = {
    scenario: name,
    ran: false,
    reason: null,
    passed: false,
    checks: [],
    observed: {},
    userData: null,
    openExternal: [],
    blockedGitHubRequests: [],
    ghCalls: [],
    ghLeftRunning: [],
    consoleErrors: [],
    screenshots: [],
    quit: null,
    durationMs: 0,
  };
  const log = [];
  const home = mkdtempSync(join(fixtures.scratch, `${name}-`));
  const standIn =
    scenario.standIn === undefined
      ? null
      : makeStandIn(join(home, "gh"), scenario.standIn(fixtures));
  let app = null;
  try {
    const launched = await launch({
      userData: join(home, "userData"),
      rvwHome: fixtures.rvwHome,
      settings: scenario.settings(standIn),
      argv: scenario.argv?.(fixtures) ?? [],
      log,
    });
    app = launched.app;
    report.userData = launched.where.userData;
    launched.page.on("console", (message) => {
      if (message.type() === "error") {
        report.consoleErrors.push(message.text());
      }
    });
    report.ran = true;
    await scenario.run({
      app,
      page: launched.page,
      fixtures,
      observe: (key, value) => {
        report.observed[key] = value;
      },
      check: (label, pass, saw) => {
        report.checks.push({ check: label, pass, saw });
      },
      shot: async (label) => {
        const file = `${name}-${label}.png`;
        await launched.page.screenshot({ path: join(outDir, file) });
        report.screenshots.push(file);
      },
    });
  } catch (error) {
    report.reason = error instanceof Error ? (error.stack ?? error.message) : String(error);
  } finally {
    if (app !== null) {
      try {
        const seen = await recorded(app);
        report.openExternal = seen.opened;
        report.blockedGitHubRequests = seen.blocked;
      } catch {
        // The app is already gone; its recorders went with it, and `reason` says why.
      }
      report.quit = await quit(app);
    }
    if (standIn !== null) {
      report.ghCalls = standIn.calls();
      report.ghLeftRunning = report.ghCalls
        .map((call) => call.pid ?? call.hanging)
        .filter((pid) => typeof pid === "number" && isAlive(pid));
    }
  }
  report.passed =
    report.ran &&
    report.reason === null &&
    report.checks.length > 0 &&
    report.checks.every((check) => check.pass) &&
    report.blockedGitHubRequests.length === 0 &&
    report.ghLeftRunning.length === 0 &&
    report.quit?.forced === false;
  report.durationMs = Date.now() - started;
  writeFileSync(join(outDir, `${name}.json`), `${JSON.stringify(report, null, 2)}\n`);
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
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), "rvw-drive-")));
  try {
    const fixtures = buildFixtures(scratch);
    cpSync(fixtures.prArtifact, join(outDir, "pr-session.reviewer.json"));
    let failed = 0;
    for (const name of names) {
      const report = await runScenario(name, SCENARIOS[name], fixtures, outDir);
      if (!report.passed) {
        failed += 1;
      }
      console.log(`${report.passed ? "pass" : "FAIL"} ${name} (${report.durationMs} ms)`);
    }
    return failed === 0 ? 0 : 1;
  } finally {
    if (keep) {
      console.log(`scratch kept at ${scratch}`);
    } else {
      rmSync(scratch, { recursive: true, force: true });
    }
  }
}

process.exitCode = await main(process.argv.slice(2));
