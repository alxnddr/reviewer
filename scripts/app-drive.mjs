import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  appendFileSync,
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
import { BRANCH_SCENARIOS } from "./app-drive-branches.mjs";
import { COMMAND_SCENARIOS } from "./app-drive-command.mjs";
import { FORM_SCENARIOS } from "./app-drive-forms.mjs";
import { POSTING_SCENARIOS } from "./app-drive-posting.mjs";
import { PULL_REQUEST_SCENARIOS } from "./app-drive-pull-request.mjs";
import { QUEUE_SCENARIOS } from "./app-drive-queue.mjs";
import { RESTORE_SCENARIOS } from "./app-drive-restore.mjs";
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
  settle,
  signedInTable,
  survivors,
  START_PAGE_MARK,
  until,
} from "./app-drive-lib.mjs";

const ALIAS_PR = { host: "github.com", owner: "acme", repo: "aliased", number: 1 };
const CONTROL_PR = { host: "github.com", owner: "acme", repo: "elsewhere", number: 1 };

// OpenSSH reads ~/.ssh/config from the passwd home, not $HOME.
const SSH_CONFIG = join(userInfo().homedir, ".ssh", "config");
const SSH_ALIAS = /^[A-Za-z0-9][A-Za-z0-9.-]*$/u;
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

const MOVED_HEAD = "e".repeat(40);

const SHADOW_DIRS = [".local/bin", "bin"];
const HOMEBREW_RVW = "/opt/homebrew/bin/rvw";
const INSTALLED_RVW = "/usr/local/bin/rvw";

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
  const prArtifact = emitReview({ scratch, rvwHome, repo }, DRAFT, ["--pr", "acme/widget#42"]);

  const clone = join(scratch, "alias-clone");
  git(scratch, "clone", "-q", repo.path, clone);
  const plainArtifact = emitReview({ scratch, rvwHome, repo: { ...repo, path: clone } }, DRAFT, []);

  return {
    scratch,
    rvwHome,
    repo,
    prArtifact,
    plainArtifact,
    clone: realpathSync(clone),
    shared: new Map(),
  };
}

function movedTable(fixtures) {
  return signedInTable({
    [PR_ENDPOINT]: [jsonAnswer(pullRequestJson({ head: MOVED_HEAD, baseSha: fixtures.repo.base }))],
    [compareEndpoint(fixtures.repo.head, MOVED_HEAD)]: [
      jsonAnswer({ status: "ahead", ahead_by: 2, behind_by: 0, commits: [], files: [] }),
    ],
  });
}

const CLI_NOTICE_ID = "cli-notice";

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

function bridgeStatus(page) {
  return page.evaluate(() => window.reviewer.getGitHubStatus());
}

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
    "the facts line names the head alone, feature, since it goes into the default branch",
    movedText?.includes("feature") === true && !movedText.includes("→ main"),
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
        .filter((span) => span.closest('[role="tab"]') === null)
        .map((span) => span.textContent ?? "")
        .find((text) => text.startsWith("#42 ")) ?? null,
  );
  run.observe("railBarLabel", railLabel);
  run.check(
    "the rail's bar reads #42 then feature, the facts line's spelling, and no commit range",
    railLabel === "#42 feature",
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

function sha256Hex(text) {
  return createHash("sha256").update(text).digest("hex");
}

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

function standInOnPath(appHome, dir) {
  const line = `export PATH='${dir}':"$PATH"\n`;
  for (const name of [".zprofile", ".bash_profile", ".profile"]) {
    appendFileSync(join(appHome, name), line);
  }
}

const REAL_GH_PATHS = ["/opt/homebrew/bin/gh", "/usr/local/bin/gh", "/opt/local/bin/gh"];

const SCENARIOS = {
  "no-gh": {
    settings: () => ({}),
    skip: () =>
      REAL_GH_PATHS.some((path) => existsSync(path))
        ? "a real gh is installed at a fixed path"
        : null,
    run: async (run) => {
      const status = await bridgeStatus(run.page);
      run.observe("githubStatus", status);
      run.check("github:status says gh is not installed", status.kind === "notInstalled", status);
      const { sentence, lines } = await readGitHubSettings(run);
      run.observe("connectionSentence", sentence);
      run.check("Settings ▸ GitHub draws the account's sentence", sentence !== null, sentence);
      const wanted = [
        "Install gh",
        "brew install gh",
        "Sign in to GitHub",
        "gh auth login",
        "When you press Review",
        "Prompt",
        "Tell me when a review is requested",
      ];
      run.check(
        "with no gh, Settings ▸ GitHub draws the two steps with their commands, then the three other sections",
        wanted.every((line) => lines.includes(line)) && !lines.includes("Use a token instead"),
        lines,
      );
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
    settings: () => ({}),
    run: async (run) => {
      const status = await bridgeStatus(run.page);
      run.observe("githubStatus", status);
      run.check(
        `github:status says gh is connected as ${STAND_IN_LOGIN}`,
        status.kind === "connected" && status.login === STAND_IN_LOGIN,
        status,
      );
      const { sentence, lines } = await readGitHubSettings(run);
      run.observe("connectionSentence", sentence);
      run.check(
        `Settings ▸ GitHub names ${STAND_IN_LOGIN}`,
        sentence?.includes(STAND_IN_LOGIN) === true,
        sentence,
      );
      run.check(
        "with gh connected, Settings ▸ GitHub draws no step and names gh auth switch",
        !lines.includes("Install gh") &&
          lines.some((line) => line.includes("gh auth switch")) &&
          !lines.includes("Use a token instead"),
        lines,
      );
      await run.shot("settings-github");
      await run.page.keyboard.press("Escape");

      run.observe(
        "reviewPullRequestOpenedFromMenu",
        await clickMenu(run.app, ["File", "Review Pull Request…"]),
      );
      const dialog = run.page.getByRole("dialog");
      await dialog.waitFor();
      const dialogText = await dialog.innerText();
      run.observe(
        "dialogText",
        dialogText.split("\n").filter((line) => line !== ""),
      );
      run.check(
        "Review Pull Request… draws no inbox",
        !dialogText.includes("Waiting on your review"),
        dialogText,
      );
      const inboxAsked = run.standIn
        .calls()
        .filter((call) => call.argv?.join(" ").includes("/search/issues") === true).length;
      run.check("the inbox's search is never asked", inboxAsked === 0, inboxAsked);
      await run.shot("review-pull-request");
    },
  },

  "pr-session": {
    standIn: movedTable,
    settings: () => ({}),
    argv: (fixtures) => [fixtures.prArtifact],
    run: async (run) => {
      await drivePullRequestSession(run, run.appHome);
    },
  },

  "cli-notice": {
    standIn: movedTable,
    settings: () => ({}),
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

  "keys-and-menus": {
    standIn: movedTable,
    settings: () => ({}),
    run: async (run) => {
      await run.page.getByText(START_PAGE_MARK).first().waitFor();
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
      await run.page.waitForTimeout(1500);
      const openedOnPlain = await recorded(run.app);
      run.check("g opens nothing there", openedOnPlain.opened.length === 0, openedOnPlain.opened);
      await run.shot("plain-review");

      await run.relaunch({
        argv: [run.fixtures.prArtifact],
        settings: {},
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

  ...POSTING_SCENARIOS,
  ...RESTORE_SCENARIOS,
  ...PULL_REQUEST_SCENARIOS,
  ...QUEUE_SCENARIOS,
  ...COMMAND_SCENARIOS,
  ...WATCH_SCENARIOS,
  ...FORM_SCENARIOS,
  ...SUMMARY_SCENARIOS,
  ...TAB_SCENARIOS,
  ...BRANCH_SCENARIOS,
};

for (const scenario of Object.values(SCENARIOS)) {
  if (scenario.standIn === undefined && scenario !== SCENARIOS["no-gh"]) {
    scenario.standIn = () => ({ ...signedInTable({}), auth: { hosts: {} } });
    scenario.standInOnPath = true;
  }
}

const OUTLIVE_WAIT_MS = 60_000;

function ownerPaths(home) {
  return {
    userdata: join(home, "Library", "Application Support", "Reviewer"),
    logs: join(home, "Library", "Logs", "Reviewer"),
    rvw: join(home, ".rvw"),
    gitconfig: join(home, ".gitconfig"),
    "localbin-rvw": join(home, ".local", "bin", "rvw"),
  };
}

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

function callForEvidence(call) {
  if (!Array.isArray(call.argv)) {
    return call;
  }
  let stdin = call.stdin;
  try {
    stdin = stdin === null ? null : JSON.parse(stdin);
  } catch {}
  return { argv: call.argv, stdin };
}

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
  const appHome = join(home, "home");
  mkdirSync(appHome, { recursive: true });
  let standIn = null;
  let current = null;
  let clipboardHeld = null;
  const outliving = new Set();

  const check = (label, pass, saw) => {
    report.checks.push({ check: label, pass, saw });
  };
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
    } catch {}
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
    if (standIn !== null && scenario.standInOnPath !== false) {
      standInOnPath(appHome, dirname(standIn.path));
    }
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
      if (argv.length > 0) {
        await frontArrivedReview(launched.page);
      }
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
      shotAsIs: async (label) => {
        const file = `${name}-${label}.png`;
        await current.page.screenshot({ path: join(outDir, file) });
        report.screenshots.push(file);
      },
      saveText: (label, text) => {
        writeFileSync(join(outDir, `${name}-${label}`), text);
      },
      copiedText: () => copiedText(current, clipboardHeld),
      clipboardHolds: (text) => clipboardHolds(current, clipboardHeld, text),
      relaunch: async ({ argv = [], settings } = {}) => {
        await close();
        await open({ settings, argv });
      },
      quit: () => close(),
      letOutlive: (pgid) => {
        outliving.add(pgid);
      },
    };
    await scenario.run(run);
  } catch (error) {
    report.reason = error instanceof Error ? (error.stack ?? error.message) : String(error);
    if (error?.quit !== undefined) {
      report.quits.push(error.quit);
    }
    if (current !== null) {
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

async function frontArrivedReview(page) {
  await until(async () => {
    if ((await page.locator('[role="tab"][aria-selected="true"]').count()) > 0) {
      return true;
    }
    const behind = page.locator('[role="tab"][aria-selected="false"]');
    if ((await behind.count()) === 0) {
      return null;
    }
    await behind.last().click();
    return true;
  }, 10_000);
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
    const prForm = /\.reviewer\/?$/u.test(fixtures.prArtifact) ? ".reviewer" : ".reviewer.zip";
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
    const changed = diffOwnerState(outDir, ownerBefore, listOwnerState(outDir, "after"));
    console.log(
      changed.length === 0
        ? "the reader's state is unchanged (owner-*.diff are empty)"
        : `the reader's state CHANGED: ${changed.map((name) => `owner-${name}.diff`).join(", ")}`,
    );
  }
}

process.exitCode = await main(process.argv.slice(2));
