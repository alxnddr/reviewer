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
  ROOT,
  auditGhCalls,
  clickMenu,
  compareDiffEndpoint,
  emitReview,
  focusWindow,
  git,
  graphqlAnswer,
  jsonAnswer,
  makeRepo,
  PR,
  PR_ENDPOINT,
  pullRequestJson,
  signedInTable,
  sourceConstant,
  STAND_IN_LOGIN,
  until,
} from "./app-drive-lib.mjs";

export const PULL_REQUEST_NODE = "PR_kwDOacme42";

export const PENDING_REVIEW_NODE = "PRR_kwDOpending1";

export const THREADS = [1, 2, 3].map((n) => ({
  thread: `PRRT_kwDOthread${n}`,
  comment: `PRRC_kwDOcomment${n}`,
  url: `https://github.com/${PR.owner}/${PR.repo}/pull/${PR.number}#discussion_r900${n}`,
}));

export const PENDING_MARK = "Pending on GitHub";

export const LEFT_OUT = "legacy.ts";

const DIFF_TYPE = "application/vnd.github.diff; charset=utf-8";

function makePostingRepo(path) {
  const repo = makeRepo(path);
  git(path, "checkout", "-q", "main");
  writeFileSync(
    join(path, LEFT_OUT),
    [
      "export function legacy(): number {",
      "  // kept for old callers",
      "  return 1;",
      "}",
      "",
    ].join("\n"),
  );
  git(path, "add", ".");
  git(path, "commit", "-q", "-m", "legacy: keep one");
  const base = git(path, "rev-parse", "HEAD");
  git(path, "checkout", "-q", "feature");
  git(path, "rebase", "-q", "main");
  writeFileSync(
    join(path, LEFT_OUT),
    [
      "export function legacy(): number {",
      "  // kept for old callers",
      "  return 2;",
      "}",
      "",
    ].join("\n"),
  );
  git(path, "add", ".");
  git(path, "commit", "-q", "-m", "legacy: return two");
  return { ...repo, base, head: git(path, "rev-parse", "HEAD") };
}

export const POSTING_DRAFT = {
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
      body: "Every error is retried, a 404 included.",
      postable: "A 404 is retried three times here. Could this retry only network failures?",
    },
    {
      file: "retry.ts",
      side: "additions",
      startLine: 1,
      endLine: 2,
      body: "No pause between tries.",
      postable: "The tries run back to back. A short backoff would give the server a moment.",
    },
    {
      file: "widget.ts",
      side: "additions",
      startLine: 4,
      endLine: 4,
      body: "Three is a magic number.",
      postable: "Could the three tries be a named constant?",
    },
    {
      file: LEFT_OUT,
      side: "additions",
      startLine: 3,
      endLine: 3,
      body: "The legacy value changed.",
      postable: "Old callers read 1 here. Is 2 safe for them?",
    },
  ],
  layers: [],
};

export function postingFixture(fixtures) {
  const kept = fixtures.shared.get("posting");
  if (kept !== undefined) {
    return kept;
  }
  const repo = makePostingRepo(join(fixtures.scratch, "posting-widget"));
  const artifact = emitReview(
    { scratch: fixtures.scratch, rvwHome: fixtures.rvwHome, repo },
    POSTING_DRAFT,
    ["--pr", `${PR.owner}/${PR.repo}#${PR.number}`],
  );
  const diff = `${git(
    repo.path,
    "diff",
    "--no-color",
    "--no-ext-diff",
    `${repo.base}...${repo.head}`,
    "--",
    "retry.ts",
    "widget.ts",
  )}\n`;
  const made = { repo, artifact, diff };
  fixtures.shared.set("posting", made);
  return made;
}

function pendingLookup(repo, first) {
  return {
    repository: {
      pullRequest: {
        id: PULL_REQUEST_NODE,
        reviews: {
          nodes:
            first === null
              ? []
              : [
                  {
                    id: PENDING_REVIEW_NODE,
                    viewerDidAuthor: true,
                    commit: { oid: repo.head },
                    comments: {
                      pageInfo: { hasNextPage: false },
                      nodes: [
                        {
                          id: first.comment,
                          path: "retry.ts",
                          line: 1,
                          originalLine: 1,
                          startLine: null,
                          originalStartLine: null,
                          body: "(the first comment, as GitHub keeps it)",
                          url: first.url,
                        },
                      ],
                    },
                  },
                ],
        },
        reviewThreads: {
          nodes:
            first === null
              ? []
              : [
                  {
                    diffSide: "RIGHT",
                    startDiffSide: null,
                    comments: { nodes: [{ id: first.comment }] },
                  },
                ],
        },
      },
    },
  };
}

export function threadAnswer(made, state = "PENDING") {
  return graphqlAnswer({
    addPullRequestReviewThread: {
      thread: {
        id: made.thread,
        comments: { nodes: [{ id: made.comment, state, url: made.url }] },
      },
    },
  });
}

export function postingTable({ repo, diff }) {
  const [first] = THREADS;
  return signedInTable({
    [PR_ENDPOINT]: [jsonAnswer(pullRequestJson({ head: repo.head, baseSha: repo.base }))],
    [compareDiffEndpoint(repo.base, repo.head)]: [
      { status: 200, headers: { "content-type": DIFF_TYPE }, body: diff },
    ],
    "POST graphql PendingReview": [
      graphqlAnswer(pendingLookup(repo, null)),
      graphqlAnswer(pendingLookup(repo, first)),
    ],
    "POST graphql StartPendingReview": [
      graphqlAnswer({ addPullRequestReview: { pullRequestReview: { id: PENDING_REVIEW_NODE } } }),
    ],
    "POST graphql AddPendingThread": THREADS.map((made) => threadAnswer(made)),
    "POST graphql PostedReviews": [
      graphqlAnswer({
        nodes: [
          {
            id: PENDING_REVIEW_NODE,
            state: "PENDING",
            comments: {
              pageInfo: { hasNextPage: false },
              nodes: THREADS.map((made) => ({ id: made.comment })),
            },
          },
        ],
      }),
    ],
  });
}

export async function enterDiff(run) {
  const identity = run.page.locator('section[aria-label^="Pull request "]');
  if ((await run.page.locator('[data-doc-page="summary"]').count()) > 0) {
    await run.page.keyboard.press("o");
  }
  const entered = await until(async () => ((await identity.count()) === 0 ? true : null));
  await walkToFirstComment(run.page);
  return entered;
}

export async function walkToFirstComment(page) {
  const stepper = page.getByRole("button", { name: "Stop navigating comments" });
  await until(async () => {
    await page.keyboard.press("n");
    await page.waitForTimeout(300);
    return (await stepper.count()) > 0 ? true : null;
  });
  if ((await stepper.count()) > 0) {
    await stepper.first().click();
  }
}

function postedMarks(page) {
  return page.evaluate(
    (text) =>
      [...document.querySelectorAll("button, span")]
        .filter(
          (element) =>
            element.textContent?.trim() === text &&
            ![...element.children].some((child) => child.textContent?.trim() === text),
        )
        .map((element) => ({ link: element.tagName === "BUTTON" })),
    PENDING_MARK,
  );
}

export function countPendingMarks(page, count) {
  return until(async () => {
    const marks = await postedMarks(page);
    return marks.length === count ? marks : null;
  }, 20_000);
}

export function summaryEntry(page) {
  return page
    .locator('section[aria-labelledby="summary-findings"]')
    .getByRole("button", { name: /^Post \d+ to GitHub…$/u });
}

export function pendingRows(page) {
  return page.evaluate(() => {
    const section = document.querySelector('section[aria-label^="Pull request "]');
    return [...(section?.querySelectorAll("p") ?? [])]
      .map((row) => row.innerText.replaceAll(/\s+/gu, " ").trim())
      .filter((text) => text.includes("pending on GitHub") || text.includes("ready to post"));
  });
}

export function threadsAsked(standIn) {
  return auditGhCalls(standIn.calls())
    .filter((entry) => entry.kind === "graphql" && entry.document === "ADD_PENDING_THREAD")
    .map((entry) => `${entry.variables.path}:${entry.variables.line}`);
}

export function queueFlow(fixtures, name) {
  const key = `queue-flow:${name}`;
  const kept = fixtures.shared.get(key);
  if (kept !== undefined) {
    return kept;
  }
  const dir = `queue-flow-${name}`;
  const made = makePullRequestFlow(fixtures, dir, join(fixtures.scratch, dir, "rvw-home"));
  fixtures.shared.set(key, made);
  return made;
}

export function makePullRequestFlow(fixtures, dir, rvwHome) {
  const root = join(fixtures.scratch, dir);
  const seed = makeRepo(join(root, "seed"));
  git(seed.path, "checkout", "-q", "main");
  const hub = join(root, "github", "widget.git");
  mkdirSync(join(root, "github"));
  git(root, "clone", "-q", "--bare", seed.path, hub);
  git(hub, "update-ref", `refs/pull/${PR.number}/head`, seed.head);

  const gitconfig = join(root, "gitconfig");
  writeFileSync(
    gitconfig,
    [
      `[url "file://${hub}"]`,
      `\tinsteadOf = https://github.com/${PR.owner}/${PR.repo}.git`,
      "",
    ].join("\n"),
  );

  const reader = join(root, "reader");
  git(root, "clone", "-q", hub, reader);
  git(reader, "remote", "set-url", "origin", `https://github.com/${PR.owner}/${PR.repo}.git`);
  git(reader, "checkout", "-q", "-b", "mine");
  writeFileSync(join(reader, "mine.txt"), "mine\n");
  git(reader, "add", ".");
  git(reader, "commit", "-q", "-m", "mine");
  const mineHead = git(reader, "rev-parse", "HEAD");
  writeFileSync(join(reader, "widget.ts"), "// edited and not committed\n");
  writeFileSync(join(reader, "notes.txt"), "untracked notes\n");
  emitReview(
    { scratch: fixtures.scratch, rvwHome, repo: { path: reader, base: seed.base, head: mineHead } },
    {
      overview: { title: "Mine", body: "A file of my own." },
      comments: [{ file: "mine.txt", side: "additions", startLine: 1, endLine: 1, body: "Mine." }],
      layers: [],
    },
    [],
  );

  const userData = join(realpathSync(root), "userData");
  return {
    seed,
    hub,
    gitconfig,
    rvwHome,
    reader: realpathSync(reader),
    userData,
    prHead: seed.head,
    mainSha: seed.base,
    worktree: join(userData, "worktrees", PR.owner, `${PR.repo}-${PR.number}`),
    history: join(userData, "history", PR.owner, `${PR.repo}-${PR.number}.md`),
  };
}

export function gitEnvOf(flow) {
  return { GIT_CONFIG_GLOBAL: flow.gitconfig, GIT_CONFIG_SYSTEM: "/dev/null" };
}

export function pushTwoCommits(flow) {
  const seed = flow.seed.path;
  git(seed, "checkout", "-q", "feature");
  for (const file of ["backoff.ts", "jitter.ts"]) {
    writeFileSync(join(seed, file), `export const ${file.replace(".ts", "")} = true;\n`);
    git(seed, "add", ".");
    git(seed, "commit", "-q", "-m", `retry: ${file}`);
  }
  const head = git(seed, "rev-parse", "HEAD");
  git(seed, "push", "-q", "--force", flow.hub, `HEAD:refs/pull/${PR.number}/head`);
  git(seed, "checkout", "-q", "main");
  return head;
}

export function worktreeHead(path) {
  return existsSync(path) ? git(path, "rev-parse", "HEAD") : null;
}

export const FOCUS_REFRESH_MS = sourceConstant(
  "src/renderer/src/lib/focus-refresh.ts",
  /export const FOCUS_REFRESH_MS = ([\d\s*]+);/u,
)
  .split("*")
  .reduce((product, factor) => product * Number(factor.trim()), 1);

export async function leaveAndReturn(run) {
  const cdp = await run.page.context().newCDPSession(run.page);
  await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: false });
  await cdp.detach();
  const before = await run.page.evaluate(() => {
    if (globalThis.rigFocusEvents === undefined) {
      globalThis.rigFocusEvents = 0;
      window.addEventListener("focus", () => {
        globalThis.rigFocusEvents += 1;
      });
    }
    return globalThis.rigFocusEvents;
  });
  const focusedFirst = await focusWindow(run);
  await run.app.evaluate(({ BrowserWindow }) => {
    globalThis.rig.reviewWindowId ??= BrowserWindow.getAllWindows()[0]?.id ?? null;
    const elsewhere = new BrowserWindow({ width: 240, height: 120, show: false });
    globalThis.rig.elsewhereId = elsewhere.id;
    elsewhere.show();
    elsewhere.focus();
  });
  const left = await until(() => run.page.evaluate(() => !document.hasFocus()), 3000);
  await run.app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.fromId(globalThis.rig.elsewhereId)?.destroy();
    const reviewWindow = BrowserWindow.fromId(globalThis.rig.reviewWindowId);
    reviewWindow?.show();
    reviewWindow?.focus();
  });
  const fired = await until(
    async () => (await run.page.evaluate(() => globalThis.rigFocusEvents)) > before,
    3000,
  );
  const steps = { focusedFirst: focusedFirst === true, lostFocus: left === true };
  if (fired !== null) {
    return {
      how: "a second window focused, then closed and the review's window focused",
      ...steps,
    };
  }
  await run.page.evaluate(() => window.dispatchEvent(new Event("focus")));
  return {
    how: "window.dispatchEvent(new Event('focus')): moving focus between windows delivered no focus event",
    ...steps,
  };
}

export const QUIET_MS = 2500;

export const BAD_CREDENTIALS = {
  status: 401,
  headers: { "content-type": "application/json; charset=utf-8" },
  body: JSON.stringify({
    message: "Bad credentials",
    documentation_url: "https://docs.github.com/rest",
    status: "401",
  }),
};

export const CONNECTED = `Signed in as ${STAND_IN_LOGIN}`;

export function queueSearches(standIn) {
  return auditGhCalls(standIn.calls()).filter(
    (entry) => entry.kind === "graphql" && entry.document === "REVIEW_QUEUE",
  ).length;
}

export const MIN_WINDOW = { width: 800, height: 500 };

export function queueSection(page) {
  return page.locator('section[aria-labelledby="review-queue-heading"]');
}

export function rowSaid(queue, predicate, timeoutMs) {
  return until(async () => {
    const status = queue.locator('[role="status"]');
    const text = (await status.count()) > 0 ? (await status.first().innerText()).trim() : "";
    return predicate(text) ? text : null;
  }, timeoutMs);
}

export function conversationReads(standIn) {
  return auditGhCalls(standIn.calls()).filter(
    (entry) => entry.kind === "graphql" && entry.document === "PULL_REQUEST_CONVERSATION",
  ).length;
}

export function readIfThere(path) {
  return existsSync(path) ? readFileSync(path, "utf8") : null;
}

export const QUEUED_TITLE = "Retry the widget fetch";

const MENU_CLOSE_TAB = sourceConstant("src/shared/ipc.ts", /menuCloseTab: "([^"]+)"/u);

export async function closeTabFromMenu(run, observeAs) {
  const focusedInMain = () =>
    run.app.evaluate(({ BrowserWindow }) => BrowserWindow.getFocusedWindow() !== null);
  const before = await focusedInMain();
  const pageFocused = await focusWindow(run);
  const after = await focusedInMain();
  run.observe(observeAs, {
    mainFocusedBefore: before,
    pageFocused,
    mainFocusedAfter: after,
    via: after ? "menu" : "event",
  });
  if (after) {
    await clickMenu(run.app, ["File", "Close Tab"]);
    return;
  }
  await run.app.evaluate(({ BrowserWindow }, event) => {
    BrowserWindow.getAllWindows()[0]?.webContents.send(event);
  }, MENU_CLOSE_TAB);
}

export const RVW = join(ROOT, "dist", "rvw.js");

export const AGENT_COMMAND_FIXTURE = join(ROOT, "src", "main", "agent-command", "fixture.ts");

export function settingsFile(run) {
  return JSON.parse(readFileSync(join(run.where.userData, "settings.json"), "utf8"));
}

export async function closeSettings(page) {
  for (let press = 0; press < 3 && (await page.getByRole("dialog").count()) > 0; press += 1) {
    await page.evaluate(() => {
      if (document.activeElement instanceof HTMLElement) {
        document.activeElement.blur();
      }
    });
    await page.keyboard.press("Escape");
    await page.waitForTimeout(300);
  }
}

export function recordings(appHome) {
  const dir = join(appHome, "recorded");
  if (!existsSync(dir)) {
    return [];
  }
  return readdirSync(dir)
    .toSorted()
    .map((name) => JSON.parse(readFileSync(join(dir, name), "utf8")));
}

export async function installRig(fixtures, appHome, { key, login, extra }) {
  let createCommandRig;
  try {
    ({ createCommandRig } = await import(AGENT_COMMAND_FIXTURE));
  } catch (error) {
    throw new Error(
      `node could not load ${AGENT_COMMAND_FIXTURE} (it strips TypeScript's types from node 22.18): ${String(error)}`,
      { cause: error },
    );
  }
  const rig = createCommandRig({ login });
  for (const name of [".zshenv", ".zprofile", ".zshrc", ".bash_profile", ".profile"]) {
    copyFileSync(join(rig.home, name), join(appHome, name));
  }
  const program = join(rig.bin, extra.name);
  writeFileSync(program, extra.script(rig));
  chmodSync(program, 0o755);
  fixtures.shared.set(`rig:${key}`, rig);
  return rig;
}

export function rvw(cwd, rvwHome, args, input = "") {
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

export function rvwOk(cwd, rvwHome, args, input = "") {
  const result = rvw(cwd, rvwHome, args, input);
  if (result.status !== 0) {
    throw new Error(`rvw ${args.join(" ")} exited ${result.status}: ${result.stderr}`);
  }
  return result.stdout;
}
