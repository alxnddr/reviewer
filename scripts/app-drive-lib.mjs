import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { _electron } from "playwright";

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const MAIN_ENTRY = join(ROOT, "out", "main", "index.js");
const STAND_IN_SCRIPT = join(ROOT, "src", "main", "github", "gh-stand-in.mjs");
const ELECTRON = createRequire(import.meta.url)("electron");

// Chromium's resolver refuses these, so nothing reaches GitHub however it is asked.
const RESOLVER_RULES = [
  "MAP github.com ~NOTFOUND",
  "MAP *.github.com ~NOTFOUND",
  "MAP *.githubusercontent.com ~NOTFOUND",
].join(", ");
const GITHUB_URL_PATTERNS = [
  "*://github.com/*",
  "*://*.github.com/*",
  "*://*.githubusercontent.com/*",
];

export const STAND_IN_LOGIN = "octocat";
const STAND_IN_VERSION = "2.106.1";
export const PR = { host: "github.com", owner: "acme", repo: "widget", number: 42 };

const STEP_TIMEOUT_MS = 15_000;
const QUIT_TIMEOUT_MS = 10_000;
const POLL_MS = 100;

export const FIXTURE_GIT_ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_SYSTEM: "/dev/null",
  GIT_AUTHOR_NAME: "Fixture",
  GIT_AUTHOR_EMAIL: "fixture@example.invalid",
  GIT_COMMITTER_NAME: "Fixture",
  GIT_COMMITTER_EMAIL: "fixture@example.invalid",
  // Keeps git status from refreshing the index of the checkout it compares.
  GIT_OPTIONAL_LOCKS: "0",
};

export function git(cwd, ...args) {
  return execFileSync("git", ["-c", "core.hooksPath=/dev/null", ...args], {
    cwd,
    env: FIXTURE_GIT_ENV,
    encoding: "utf8",
  }).trim();
}

export function makeRepo(path) {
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

export const DRAFT = {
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

function writeDraftFolder(folder, repo, draft) {
  const pin = (ref) =>
    execFileSync("git", ["rev-parse", "--verify", `${ref}^{commit}`], {
      cwd: repo.path,
      env: FIXTURE_GIT_ENV,
      encoding: "utf8",
    }).trim();
  const reviewJson = {
    format: 2,
    repo: realpathSync(repo.path),
    base: repo.base,
    head: repo.head,
    pinned: { base: pin(repo.base), head: pin(repo.head) },
  };
  const artifact = { repo: reviewJson.repo, base: repo.base, head: repo.head, ...draft };
  const made = spawnSync(
    "bun",
    [
      "-e",
      `const { ReviewArtifact } = await import(${JSON.stringify(join(ROOT, "src/shared/review.ts"))});
       const { filesOfArtifact } = await import(${JSON.stringify(join(ROOT, "src/shared/review-files/write.ts"))});
       const { mkdirSync, writeFileSync } = await import("node:fs");
       const { dirname, join } = await import("node:path");
       const [folder, artifact, reviewJson] = process.argv.slice(1);
       const files = new Map(filesOfArtifact(ReviewArtifact.parse(JSON.parse(artifact))));
       files.delete("patch.diff");
       files.set("review.json", new TextEncoder().encode(JSON.stringify(JSON.parse(reviewJson), null, 2) + "\\n"));
       for (const [path, bytes] of files) {
         mkdirSync(dirname(join(folder, path)), { recursive: true });
         writeFileSync(join(folder, path), bytes);
       }`,
      folder,
      JSON.stringify(artifact),
      JSON.stringify(reviewJson),
    ],
    { encoding: "utf8" },
  );
  if (made.status !== 0) {
    throw new Error(`could not write the draft folder: ${made.stderr}`);
  }
}

export function emitReview({ scratch, rvwHome, repo }, draft, extra) {
  const folder = join(scratch, `draft-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  writeDraftFolder(folder, repo, draft);
  const result = spawnSync(
    "bun",
    [join(ROOT, "cli", "index.ts"), "emit", folder, "--no-open", "--json", ...extra],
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

export function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export function survivors(calls) {
  return calls.flatMap((call) => {
    const gh = call.pid ?? call.hanging;
    const found = [];
    if (typeof gh === "number" && isAlive(gh)) {
      found.push({ pid: gh, what: "gh" });
    }
    if (typeof call.sleeper === "number" && isAlive(call.sleeper)) {
      found.push({ pid: call.sleeper, what: "a child gh started" });
    }
    if (typeof gh === "number" && isGroupAlive(gh)) {
      found.push({ pid: gh, what: "a process in gh's process group" });
    }
    return found;
  });
}

export const START_PAGE_MARK = "Open a repository…";

export async function until(read, timeoutMs = STEP_TIMEOUT_MS) {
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

function settledNow(page) {
  return page.evaluate(
    () =>
      new Promise((answer) => {
        requestAnimationFrame(() =>
          requestAnimationFrame(() => {
            const moving = document
              .getAnimations()
              .filter(
                (animation) =>
                  animation.playState === "running" &&
                  animation.effect?.getComputedTiming().endTime !== Infinity,
              ).length;
            const closing = document.querySelectorAll(
              '[data-slot="dialog-content"][data-closed], [data-slot="dialog-overlay"][data-closed]',
            ).length;
            answer(moving === 0 && closing === 0 ? true : { moving, closing });
          }),
        );
      }),
  );
}

const POINTER_TOOLTIP_CLOSE_MS = 1500;

const POINTER_TARGETS =
  '[data-slot="tooltip-trigger"], button, a, input, textarea, select, label, [role="button"], [role="tab"], [role="menuitem"], [role="option"]';

export async function restPointer(page) {
  const spot = await page.evaluate((targets) => {
    const inset = 4;
    const width = window.innerWidth;
    const height = window.innerHeight;
    const candidates = [
      [width / 2, height - inset],
      [inset, height - inset],
      [width - inset, height - inset],
      [width / 2, height / 2],
      [width - inset, height / 2],
      [width / 2, inset],
    ];
    for (const [x, y] of candidates) {
      const element = document.elementFromPoint(x, y);
      if (element !== null && element.closest(targets) === null) {
        return { x, y };
      }
    }
    return null;
  }, POINTER_TARGETS);
  if (spot === null) {
    return { noSpot: "every candidate point is over a control or a tooltip's trigger" };
  }
  await page.mouse.move(spot.x, spot.y);
  const tooltips = page.locator('[data-slot="tooltip-content"]');
  const allClosed = (timeoutMs) =>
    until(async () => ((await tooltips.count()) === 0 ? true : null), timeoutMs);
  if ((await allClosed(POINTER_TOOLTIP_CLOSE_MS)) === true) {
    return true;
  }
  await page.evaluate(() => {
    const focused = document.activeElement;
    if (
      focused instanceof HTMLElement &&
      focused.closest('[data-slot="tooltip-trigger"]') !== null
    ) {
      focused.blur();
    }
  });
  return (await allClosed(STEP_TIMEOUT_MS)) === true
    ? true
    : { tooltipOpen: await tooltips.allInnerTexts() };
}

export async function settle(page, timeoutMs = STEP_TIMEOUT_MS) {
  let last = null;
  const settled = await until(async () => {
    last = await settledNow(page);
    return last === true;
  }, timeoutMs);
  return settled === true ? true : last;
}

const CONNECTION_SENTENCE_ID = "github-connection-sentence";

const CONNECTION_PENDING = "Finding out how Reviewer reaches GitHub…";

export function connectionSentenceNow(page) {
  return page.evaluate(
    ([id, pending]) => {
      const text = document.getElementById(id)?.textContent?.trim() ?? null;
      return text === pending ? null : text;
    },
    [CONNECTION_SENTENCE_ID, CONNECTION_PENDING],
  );
}

export function connectionSentence(run) {
  return until(() => connectionSentenceNow(run.page));
}

export function makeStandIn(dir, table) {
  mkdirSync(dir, { recursive: true });
  const path = join(dir, "gh");
  writeFileSync(
    path,
    `#!/bin/sh\nGH_CONFIG_DIR='${dir}' RVW_STAND_IN_HOME='${dir}' exec '${process.execPath}' '${STAND_IN_SCRIPT}' "$@"\n`,
  );
  chmodSync(path, 0o755);
  const tablePath = join(dir, "rvw-stand-in.json");
  writeFileSync(tablePath, JSON.stringify(table));
  const records = () => {
    const file = join(dir, "rvw-stand-in-calls.jsonl");
    if (!existsSync(file)) {
      return [];
    }
    return readFileSync(file, "utf8")
      .split("\n")
      .filter((line) => line !== "")
      .map((line) => JSON.parse(line));
  };
  return {
    path,
    setTable: (next) => {
      writeFileSync(`${tablePath}.next`, JSON.stringify(next));
      renameSync(`${tablePath}.next`, tablePath);
      rmSync(join(dir, "rvw-stand-in-used"), { recursive: true, force: true });
    },
    calls: () =>
      records().map((record) =>
        Array.isArray(record.argv)
          ? { argv: record.argv, stdin: record.stdin ?? null, pid: record.pid }
          : { hanging: record.hanging, sleeper: record.sleeper ?? null },
      ),
    environments: () =>
      records().flatMap((record) => (record.env === undefined ? [] : [record.env])),
  };
}

export function standInExit(table, argv, stdin) {
  const dir = mkdtempSync(join(tmpdir(), "rvw-stand-in-exit-"));
  try {
    writeFileSync(join(dir, "rvw-stand-in.json"), JSON.stringify(table));
    const result = spawnSync(process.execPath, [STAND_IN_SCRIPT, ...argv], {
      input: stdin,
      env: { ...process.env, GH_CONFIG_DIR: dir, RVW_STAND_IN_HOME: dir },
      encoding: "utf8",
    });
    return result.status;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export function jsonAnswer(body) {
  return {
    status: 200,
    headers: { "content-type": "application/json; charset=utf-8" },
    body: JSON.stringify(body),
  };
}

export function graphqlAnswer(data) {
  return jsonAnswer({ data });
}

export function signedInTable(api) {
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
    api: { [QUEUE_KEY]: [queueAnswer([])], ...api },
  };
}

export function pullRequestJson({ head, baseSha, title = "Retry the widget fetch", body = "" }) {
  return {
    number: PR.number,
    state: "open",
    title,
    user: { login: "mira" },
    draft: false,
    merged: false,
    merged_at: null,
    closed_at: null,
    body,
    additions: 12,
    deletions: 1,
    changed_files: 2,
    head: { label: `${PR.owner}:feature`, ref: "feature", sha: head },
    base: {
      label: `${PR.owner}:main`,
      ref: "main",
      sha: baseSha,
      repo: { full_name: `${PR.owner}/${PR.repo}`, default_branch: "main" },
    },
  };
}

export const PR_ENDPOINT = `GET /repos/${PR.owner}/${PR.repo}/pulls/${PR.number}`;

export function compareEndpoint(base, head) {
  return `GET /repos/${PR.owner}/${PR.repo}/compare/${base}...${head}?per_page=1`;
}

export function compareDiffEndpoint(base, head) {
  return `GET /repos/${PR.owner}/${PR.repo}/compare/${base}...${head}`;
}

export function inboxEndpoint(reviewer) {
  const url = new URL("/search/issues", "https://api.github.com");
  url.searchParams.set("q", `is:pr is:open archived:false review-requested:${reviewer}`);
  url.searchParams.set("sort", "updated");
  url.searchParams.set("order", "desc");
  url.searchParams.set("per_page", "50");
  return `${url.pathname}${url.search}`;
}

export const QUEUE_KEY = "POST graphql ReviewQueue";

export function queueNode({
  number,
  title,
  head,
  owner = PR.owner,
  repo = PR.repo,
  author = "mira",
  draft = false,
  updatedAt = "2026-12-07T09:30:00Z",
  base = "main",
  mine = null,
  requested = true,
}) {
  return {
    kind: "PullRequest",
    number,
    title,
    url: `https://github.com/${owner}/${repo}/pull/${number}`,
    isDraft: draft,
    updatedAt,
    headRefOid: head,
    baseRefName: base,
    author: author === null ? null : { login: author },
    repository: { nameWithOwner: `${owner}/${repo}` },
    viewerLatestReview:
      mine === null
        ? null
        : {
            state: mine.state,
            submittedAt: mine.at ?? "2026-12-05T16:00:00Z",
            commit: mine.commit === null ? null : { oid: mine.commit },
          },
    viewerLatestReviewRequest: requested ? { id: `RR_${owner}_${repo}_${number}` } : null,
  };
}

export function queueAnswer(nodes, issueCount = nodes.length) {
  return graphqlAnswer({ search: { issueCount, nodes } });
}

export const CONVERSATION_KEY = "POST graphql PullRequestConversation";

export function conversationComment({
  id,
  body,
  author = "mira",
  bot = false,
  mine = false,
  at = "2026-12-05T11:00:00Z",
  commit = null,
}) {
  return {
    url: `https://github.com/${PR.owner}/${PR.repo}/pull/${PR.number}#discussion_r${id}`,
    body,
    createdAt: at,
    viewerDidAuthor: mine,
    author: author === null ? null : { kind: bot ? "Bot" : "User", login: author },
    originalCommit: commit === null ? null : { oid: commit },
  };
}

export function conversationThread({
  comments,
  path = "src/app.ts",
  line = 1,
  originalLine = line,
  resolved = false,
  outdated = false,
}) {
  return {
    isResolved: resolved,
    isOutdated: outdated,
    path,
    line,
    originalLine,
    comments: { totalCount: comments.length, nodes: comments },
  };
}

export function conversationReview({
  state,
  body = "",
  author = "mira",
  bot = false,
  mine = false,
  at = "2026-12-05T16:00:00Z",
  commit = null,
}) {
  return {
    state,
    submittedAt: state === "PENDING" ? null : at,
    body,
    viewerDidAuthor: mine,
    author: author === null ? null : { kind: bot ? "Bot" : "User", login: author },
    commit: commit === null ? null : { oid: commit },
  };
}

export function conversationAnswer({
  head,
  threads = [],
  reviews = [],
  title = "Pull request",
  author = "mira",
}) {
  return graphqlAnswer({
    repository: {
      pullRequest: {
        title,
        headRefOid: head,
        author: author === null ? null : { kind: "User", login: author },
        reviews: { totalCount: reviews.length, nodes: reviews },
        reviewThreads: { totalCount: threads.length, nodes: threads },
      },
    },
  });
}

export function sourceConstant(file, pattern) {
  const text = readFileSync(join(ROOT, file), "utf8");
  const match = pattern.exec(text);
  if (match?.[1] === undefined) {
    throw new Error(`${file} no longer has ${pattern}`);
  }
  return match[1];
}

function graphqlDocuments() {
  const text = readFileSync(join(ROOT, "src", "main", "github", "graphql-documents.ts"), "utf8");
  const documents = new Map();
  for (const match of text.matchAll(/^const (\w+) = `([^`]*)`;$/gmu)) {
    documents.set(match[2], match[1]);
  }
  return documents;
}

export function graphqlDocument(name) {
  const text = [...graphqlDocuments()].find(([, constant]) => constant === name)?.[0];
  if (text === undefined) {
    throw new Error(`graphql-documents.ts no longer has ${name}`);
  }
  return text;
}

const MUTATION_DOCUMENTS = new Set([
  "START_PENDING_REVIEW",
  "ADD_PENDING_THREAD",
  "DELETE_PENDING_COMMENT",
  "SUBMIT_REVIEW",
]);

function hasEventKey(value) {
  if (Array.isArray(value)) {
    return value.some((item) => hasEventKey(item));
  }
  if (value !== null && typeof value === "object") {
    return Object.entries(value).some(([key, inner]) => key === "event" || hasEventKey(inner));
  }
  return false;
}

export function auditGhCalls(calls) {
  const accept = {
    json: sourceConstant("src/main/github/client.ts", /json: "([^"]+)"/u),
    diff: sourceConstant("src/main/github/client.ts", /diff: "([^"]+)"/u),
  };
  const apiVersion = sourceConstant(
    "src/main/github/client.ts",
    /export const GITHUB_API_VERSION = "([^"]+)";/u,
  );
  const documents = graphqlDocuments();
  const head = ["api", "--hostname", "github.com", "--method"];
  return calls
    .filter((call) => Array.isArray(call.argv))
    .map(({ argv, stdin }) => {
      const line = argv.join(" ");
      if (line === "--version") {
        return { kind: "version" };
      }
      if (line === "auth status --json hosts --hostname github.com --active") {
        return { kind: "authStatus" };
      }
      if (argv.slice(0, 4).join(" ") !== head.join(" ")) {
        return { kind: "refused", why: "not a fixed form", argv };
      }
      return argv[4] === "POST"
        ? auditPost(argv, stdin, documents)
        : auditGet(argv, { accept, apiVersion });
    });
}

function auditPost(argv, stdin, documents) {
  if (argv.slice(5).join(" ") !== "--include --input - graphql") {
    return { kind: "refused", why: "a POST that is not the GraphQL form", argv };
  }
  let body;
  try {
    body = JSON.parse(stdin ?? "");
  } catch {
    return { kind: "refused", why: "no JSON body on stdin", argv };
  }
  const name = documents.get(body?.query);
  const keys = Object.keys(body ?? {}).toSorted();
  if (name === undefined || keys.join(",") !== "query,variables") {
    return { kind: "refused", why: "a body that is not one of the documents", argv };
  }
  const submits = /submitPullRequestReview|\bevent\s*:/u.test(body.query);
  if ((submits && name !== "SUBMIT_REVIEW") || hasEventKey(body.variables)) {
    return { kind: "refused", why: "a submit, or an event key", argv };
  }
  return {
    kind: "graphql",
    document: name,
    mutation: MUTATION_DOCUMENTS.has(name),
    variables: body.variables,
  };
}

function auditGet(argv, { accept, apiVersion }) {
  const media = Object.entries(accept).find(
    ([, value]) => argv[6] === "-H" && argv[7] === `Accept: ${value}`,
  )?.[0];
  const fixed =
    argv[4] === "GET" &&
    argv[5] === "--include" &&
    media !== undefined &&
    argv[8] === "-H" &&
    argv[9] === `X-GitHub-Api-Version: ${apiVersion}`;
  const path = fixed ? getPath(argv.slice(10), media) : undefined;
  return path === undefined
    ? { kind: "refused", why: "a GET that is not the fixed form", argv }
    : { kind: "get", media, path };
}

function getPath(tail, media) {
  let rest = tail;
  if (rest[0] === "-H" && rest[1]?.startsWith("If-None-Match: ")) {
    rest = rest.slice(2);
  }
  if (media === "diff" && rest[0] === "--allow-escape-sequences") {
    rest = rest.slice(1);
  }
  const path = rest[1];
  const fixed =
    rest.length === 2 &&
    rest[0] === "--" &&
    path !== undefined &&
    /^\/(?!\/)[!-~]*$/u.test(path) &&
    !/[:{}#]/u.test(path);
  return fixed ? path : undefined;
}

export function checkGhCalls(check, audit) {
  const refused = audit.filter((entry) => entry.kind === "refused");
  check("every gh command line is one of the fixed forms", refused.length === 0, refused);
  const graphql = audit.filter((entry) => entry.kind === "graphql");
  if (graphql.length === 0) {
    return;
  }
  const refusedPosts = refused.filter((entry) => entry.argv[4] === "POST");
  check(
    "every GraphQL body went on stdin with --input -, is a graphql-documents.ts constant, and submits only as SUBMIT_REVIEW",
    refusedPosts.length === 0,
    { documents: graphql.map((entry) => entry.document), refused: refusedPosts },
  );
}

function appEnv(rvwHome, extra) {
  const env = { ...process.env, RVW_HOME: rvwHome, ...extra, REVIEWER_DRIVE_BACKGROUND: "1" };
  for (const name of [
    "ELECTRON_RENDERER_URL",
    "ELECTRON_RUN_AS_NODE",
    "NODE_OPTIONS",
    "GITHUB_TOKEN",
    "GH_TOKEN",
    "XDG_CONFIG_HOME",
  ]) {
    delete env[name];
  }
  return env;
}

export async function launch({ userData, rvwHome, settings, argv, env, log }) {
  mkdirSync(userData, { recursive: true });
  if (settings !== undefined) {
    const file = join(userData, "settings.json");
    const kept = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
    writeFileSync(file, JSON.stringify({ ...kept, onboarded: true, ...settings }));
  }
  const app = await _electron.launch({
    executablePath: ELECTRON,
    args: [ROOT, `--user-data-dir=${userData}`, `--host-resolver-rules=${RESOLVER_RULES}`, ...argv],
    cwd: ROOT,
    env: appEnv(rvwHome, env),
    timeout: 30_000,
  });
  const child = app.process();
  child.stdout?.on("data", (chunk) => log.push(String(chunk)));
  child.stderr?.on("data", (chunk) => log.push(String(chunk)));
  try {
    return await prepareLaunched(app, userData, log);
  } catch (error) {
    const quitted = await quit(app);
    throw Object.assign(error instanceof Error ? error : new Error(String(error)), {
      quit: quitted,
    });
  }
}

async function prepareLaunched(app, userData, log) {
  const where = await app.evaluate(({ app: electronApp }) => ({
    userData: electronApp.getPath("userData"),
    sessionData: electronApp.getPath("sessionData"),
    appPath: electronApp.getAppPath(),
    packaged: electronApp.isPackaged,
  }));
  const scratchUserData = realpathSync(userData);
  if (
    realpathSync(where.userData) !== scratchUserData ||
    realpathSync(where.sessionData) !== scratchUserData
  ) {
    throw new Error(`the app is not on the scratch userData: ${JSON.stringify(where)}`);
  }
  await checkOffScreen(app, log);

  await app.evaluate(({ shell, session, dialog, BrowserWindow, app: electronApp }, patterns) => {
    const rig = { opened: [], blocked: [], dialogs: [], dialogAnswers: [] };
    globalThis.rig = rig;
    const offScreen = () => {};
    for (const method of ["show", "showInactive", "focus", "maximize", "restore", "moveTop"]) {
      BrowserWindow.prototype[method] = offScreen;
    }
    electronApp.focus = offScreen;
    electronApp.show = offScreen;
    shell.openExternal = (url) => {
      rig.opened.push(url);
      return Promise.resolve();
    };
    dialog.showMessageBox = (first, second) => {
      const options = second ?? first;
      rig.dialogs.push({
        onWindow: second !== undefined,
        type: options.type ?? null,
        message: options.message,
        detail: options.detail ?? null,
        buttons: options.buttons ?? [],
        defaultId: options.defaultId ?? null,
        cancelId: options.cancelId ?? null,
      });
      const response = rig.dialogAnswers.shift() ?? options.cancelId ?? 1;
      return Promise.resolve({ response, checkboxChecked: false });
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
  await checkOffScreen(app, log);
  return { app, page, where };
}

function offScreenState(app) {
  return app.evaluate(({ app: electronApp, BrowserWindow }) => ({
    background: process.env.REVIEWER_DRIVE_BACKGROUND === "1" && !electronApp.isPackaged,
    windows: BrowserWindow.getAllWindows().length,
    visibleWindows: BrowserWindow.getAllWindows().filter((window) => window.isVisible()).length,
    dockVisible: process.platform === "darwin" ? (electronApp.dock?.isVisible() ?? null) : null,
  }));
}

async function checkOffScreen(app, log) {
  const state = await offScreenState(app);
  if (!state.background || state.visibleWindows > 0 || state.dockVisible === true) {
    throw new Error(`the app is on screen: ${JSON.stringify(state)}`);
  }
  log.push(`[driver] off screen under REVIEWER_DRIVE_BACKGROUND: ${JSON.stringify(state)}\n`);
}

export function recorded(app) {
  return app.evaluate(() => ({
    opened: [...globalThis.rig.opened],
    blocked: [...globalThis.rig.blocked],
    dialogs: [...globalThis.rig.dialogs],
  }));
}

export function answerDialogs(app, ...responses) {
  return app.evaluate((_modules, queued) => {
    globalThis.rig.dialogAnswers.push(...queued);
  }, responses);
}

export function dialogsShown(app) {
  return app.evaluate(() => [...globalThis.rig.dialogs]);
}

export function descendants(root) {
  const listed = spawnSync("ps", ["-A", "-o", "pid=,ppid=,pgid=,comm="], { encoding: "utf8" });
  const rows = listed.stdout
    .split("\n")
    .map((line) => /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/u.exec(line))
    .filter((match) => match !== null)
    .map((match) => ({
      pid: Number(match[1]),
      ppid: Number(match[2]),
      pgid: Number(match[3]),
      comm: match[4],
    }));
  const found = [];
  const parents = new Set([root]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const row of rows) {
      if (parents.has(row.ppid) && !parents.has(row.pid)) {
        parents.add(row.pid);
        found.push({ pid: row.pid, pgid: row.pgid, comm: row.comm });
        grew = true;
      }
    }
  }
  return found;
}

export function groupOf(pid) {
  const asked = spawnSync("ps", ["-o", "pgid=", "-p", String(pid)], { encoding: "utf8" });
  const pgid = Number(asked.stdout.trim());
  return asked.status === 0 && pgid > 0 ? pgid : null;
}

export function isGroupAlive(pgid) {
  try {
    process.kill(-pgid, 0);
    return true;
  } catch {
    return false;
  }
}

const HELPERS_EXIT_MS = 10_000;

export async function stillAlive(processes) {
  const alive = () => processes.filter((entry) => isAlive(entry.pid));
  await until(() => alive().length === 0, HELPERS_EXIT_MS);
  return alive();
}

export function openedAfter(app, since) {
  return until(async () => {
    const seen = await recorded(app);
    return seen.opened.length > since ? seen.opened.slice(since) : null;
  });
}

export async function quit(app) {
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

export function clickMenu(app, path) {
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

export function menuItem(app, id) {
  return app.evaluate(({ Menu }, itemId) => {
    const item = Menu.getApplicationMenu()?.getMenuItemById(itemId);
    return item ? { label: item.label, enabled: item.enabled } : null;
  }, id);
}

export async function focusWindow(run) {
  await run.app.evaluate(({ BrowserWindow }) => {
    const driven = BrowserWindow.getAllWindows()[0] ?? null;
    BrowserWindow.getFocusedWindow = () => (driven?.isDestroyed() === false ? driven : null);
  });
  const devtools = await run.page.context().newCDPSession(run.page);
  await devtools.send("Emulation.setFocusEmulationEnabled", { enabled: true });
  return until(() => run.page.evaluate(() => document.hasFocus()), 5000);
}

const RESTORABLE_FORMATS = new Set(["text/plain", "text/html", "text/rtf", "image/png"]);
const BOOKMARK_FORMAT = "text/uri-list";

function snapshotClipboard(app) {
  return app.evaluate(({ clipboard }) => {
    const image = clipboard.readImage();
    return {
      formats: clipboard.availableFormats().toSorted(),
      text: clipboard.readText(),
      html: clipboard.readHTML(),
      rtf: clipboard.readRTF(),
      bookmark: clipboard.readBookmark(),
      image: image.isEmpty() ? null : image.toDataURL(),
    };
  });
}

function unrestorable(snapshot) {
  return snapshot.formats.filter(
    (format) =>
      !RESTORABLE_FORMATS.has(format) &&
      !(format === BOOKMARK_FORMAT && /^https?:\/\//u.test(snapshot.bookmark.url)),
  );
}

async function recordCopiesInWindow(page) {
  await page.evaluate(() => {
    const copies = [];
    globalThis.rigCopies = copies;
    Object.defineProperty(navigator.clipboard, "writeText", {
      configurable: true,
      value: (text) => {
        copies.push(String(text));
        return Promise.resolve();
      },
    });
  });
}

export async function holdClipboard(launched) {
  const snapshot = await snapshotClipboard(launched.app);
  const refused = unrestorable(snapshot);
  if (refused.length === 0) {
    return { mode: "restore", snapshot };
  }
  await recordCopiesInWindow(launched.page);
  return { mode: "untouched", formats: snapshot.formats, unrestorable: refused };
}

export async function keepHolding(held, launched) {
  if (held.mode === "untouched") {
    await recordCopiesInWindow(launched.page);
  }
}

const READ_META = /^<meta charset=['"]?utf-8['"]?>/iu;

function comparableHtml(html) {
  let bare = html;
  while (READ_META.test(bare)) {
    bare = bare.replace(READ_META, "");
  }
  return bare;
}

export async function releaseClipboard(app, held) {
  if (held.mode === "untouched") {
    return {
      mode: "untouched",
      systemClipboardChecked: false,
      reason: `the clipboard held ${held.unrestorable.join(", ")}, which Electron cannot write back, so it was never written; the app's copies were read from the window instead`,
      formats: held.formats,
    };
  }
  const before = held.snapshot;
  await app.evaluate(
    ({ clipboard, nativeImage }, kept) => {
      const data = {};
      if (kept.text !== "") {
        data.text = kept.text;
      }
      if (kept.formats.includes("text/html")) {
        data.html = kept.htmlAsWritten === "" ? kept.html : kept.htmlAsWritten;
      }
      if (kept.formats.includes("text/rtf") && kept.rtf !== "") {
        data.rtf = kept.rtf;
      }
      if (kept.bookmark.url !== "") {
        data.bookmark = kept.bookmark.title;
      }
      if (kept.image !== null) {
        data.image = nativeImage.createFromDataURL(kept.image);
      }
      clipboard.clear();
      if (Object.keys(data).length > 0) {
        clipboard.write(data);
      }
    },
    { ...before, htmlAsWritten: before.html.replace(READ_META, "") },
  );
  const after = await snapshotClipboard(app);
  const differs = [
    JSON.stringify(after.formats) === JSON.stringify(before.formats) ? null : "formats",
    after.text === before.text ? null : "text",
    comparableHtml(after.html) === comparableHtml(before.html) ? null : "html",
    after.rtf === before.rtf ? null : "rtf",
    after.image === before.image ? null : "image",
    after.bookmark.url === before.bookmark.url ? null : "bookmark",
  ].filter((field) => field !== null);
  return {
    mode: "restore",
    systemClipboardChecked: true,
    restored: differs.length === 0,
    differs,
    htmlExact: after.html === before.html,
    formatsBefore: before.formats,
    formatsAfter: after.formats,
  };
}

export function watchCopies(page) {
  return page.evaluate(() => {
    if (globalThis.rigCopyCount !== undefined) {
      return;
    }
    globalThis.rigCopyCount = 0;
    const write = navigator.clipboard.writeText.bind(navigator.clipboard);
    Object.defineProperty(navigator.clipboard, "writeText", {
      configurable: true,
      value: (text) => {
        globalThis.rigCopyCount += 1;
        return write(text);
      },
    });
  });
}

export function copiesCounted(page) {
  return page.evaluate(() => globalThis.rigCopyCount ?? null);
}

export function clipboardHolds(launched, held, text) {
  if (held?.mode !== "restore") {
    return Promise.resolve(null);
  }
  return launched.app.evaluate(
    ({ clipboard }, expected) => clipboard.readText() === expected,
    text,
  );
}

export function copiedText(launched, held) {
  if (held?.mode === "untouched") {
    return launched.page.evaluate(() => globalThis.rigCopies?.at(-1) ?? "");
  }
  return clipboardText(launched.app);
}

function clipboardText(app) {
  return app.evaluate(({ clipboard }) => clipboard.readText());
}
