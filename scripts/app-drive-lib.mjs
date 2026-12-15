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

// The parts of `app-drive.mjs` every scenario shares, whichever file holds it: git as the
// fixtures run it, `rvw emit` from source, the stand-in gh and the audit of what it was asked,
// launching and quitting the app with its recorders, the menu, and the clipboard kept for the
// reader. `app-drive.mjs`'s header says what the driver promises; this file is how.

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const MAIN_ENTRY = join(ROOT, "out", "main", "index.js");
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

export const STAND_IN_LOGIN = "octocat";
const STAND_IN_VERSION = "2.106.1";
export const PR = { host: "github.com", owner: "acme", repo: "widget", number: 42 };

export const STEP_TIMEOUT_MS = 15_000;
/** How long a quit may take before the driver forces it and fails the scenario. On a machine under
 * heavy load (a load average of 67 to 138, measured by the fifth verifier) an app whose every check
 * passed has outlived it, so a scenario that fails only on this is run again before it is read as
 * a defect. */
const QUIT_TIMEOUT_MS = 10_000;
const POLL_MS = 100;

/** git as the fixtures are built: none of the reader's config, a fixed identity, no hooks. */
export const FIXTURE_GIT_ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_SYSTEM: "/dev/null",
  GIT_AUTHOR_NAME: "Fixture",
  GIT_AUTHOR_EMAIL: "fixture@example.invalid",
  GIT_COMMITTER_NAME: "Fixture",
  GIT_COMMITTER_EMAIL: "fixture@example.invalid",
  // A `git status` the driver runs to compare the reader's checkout must not refresh its index.
  GIT_OPTIONAL_LOCKS: "0",
};

export function git(cwd, ...args) {
  return execFileSync("git", ["-c", "core.hooksPath=/dev/null", ...args], {
    cwd,
    env: FIXTURE_GIT_ENV,
    encoding: "utf8",
  }).trim();
}

/** A repository with `main` (one commit) and `feature` (one more), and both shas. */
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

/** No comment carries a `postable`: one would send the app to GitHub for its diff check. */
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

/** `draft` (overview, comments, layers) written at `folder` as the draft folder `rvw init` and
 * `rvw add` leave, pinned to `repo`'s range: through the review store's own writer, under bun,
 * because these scripts run under node and the writer is TypeScript. */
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

/** `rvw emit` from source, into `rvwHome`'s reviews, opening nothing. Answers the artifact path. */
export function emitReview(scratch, rvwHome, repo, draft, extra) {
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

/** What of the stand-in's runs is still alive: each gh, the child a hanging gh started, and
 * anything left in a gh's process group. One line per survivor, naming what it was. */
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

/** Words only the start page draws: its reviews column's door to a plain session. */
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

/** Whether the window has stopped moving: no finite animation or transition running — a dialog
 * or its overlay fading and zooming in or out (`ui/dialog.tsx`'s `animate-in`/`animate-out`), a
 * tab's fill, a fold's chevron turning — and no dialog that has closed still on screen, which
 * Base UI keeps mounted, marked `data-closed`, until its exit animation ends. Read two frames
 * after the call, so a change made just before has started its animation by then. A spinner's
 * endless animation does not count: it never ends, and a shot of it turning is the truth. */
export function settledNow(page) {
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

/** How long a tooltip the pointer left is given to close before focus is looked at. */
const POINTER_TOOLTIP_CLOSE_MS = 1500;

/** What answers a pointer resting on it: a tooltip's trigger, or a control with a hover state. */
const POINTER_TARGETS =
  '[data-slot="tooltip-trigger"], button, a, input, textarea, select, label, [role="button"], [role="tab"], [role="menuitem"], [role="option"]';

/** Moves the pointer off everything that answers it, and waits until no tooltip is open. A shot
 * is of the screen as the scenario left it, not of where the last click left the pointer: one
 * shot caught the rail button's tooltip because the pointer was still resting on it. The spot is
 * the first of a few points near the window's edges and centre with no `POINTER_TARGETS` under
 * it. A tooltip can also hang off focus rather than the pointer: a dialog closed with Escape gives
 * focus back to the button that opened it, focus-visible after a key, and its tooltip opens there.
 * So a tooltip still open once the pointer has moved has its trigger blurred, when focus is on
 * one. Answers true, or what kept the screen from it: no such spot, or a tooltip still open, by
 * its text. */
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
  // A tooltip the pointer held closes and fades well inside this.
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

/** Waits for `settledNow`. Answers true, or what was still moving when the wait ran out. */
export async function settle(page, timeoutMs = STEP_TIMEOUT_MS) {
  let last = null;
  const settled = await until(async () => {
    last = await settledNow(page);
    return last === true;
  }, timeoutMs);
  return settled === true ? true : last;
}

// --- Settings ▸ GitHub ------------------------------------------------------------------------

/** The id Settings ▸ GitHub gives its connection sentence (`GitHubConnection.tsx`). */
const CONNECTION_SENTENCE_ID = "github-connection-sentence";

/** What the connection sentence says while main has not yet said how it reaches GitHub. */
const CONNECTION_PENDING = "Finding out how Reviewer reaches GitHub…";

/** The connection sentence as drawn now: null while Settings ▸ GitHub is not open, or while main
 * has not answered. Read by id with `getElementById` — never `querySelector("#" + id)`, the rule
 * the app holds itself to. */
export function connectionSentenceNow(page) {
  return page.evaluate(
    ([id, pending]) => {
      const text = document.getElementById(id)?.textContent?.trim() ?? null;
      return text === pending ? null : text;
    },
    [CONNECTION_SENTENCE_ID, CONNECTION_PENDING],
  );
}

/** Settings ▸ GitHub's connection sentence once main has answered, or null when none is drawn. */
export function connectionSentence(run) {
  return until(() => connectionSentenceNow(run.page));
}

// --- the stand-in gh -------------------------------------------------------------------------

/** A gh on the login shell's PATH (`app-drive.mjs`'s `standInOnPath`): the stand-in behind a launcher in `dir`, answering from `table`.
 * `gh-fixture.ts` writes the same launcher, with one difference: this one also sets
 * `GH_CONFIG_DIR`, because the app hands gh the one the reader's login shell exports, if any, and
 * the stand-in keeps its table and its record of calls there — on this machine that would be the
 * reader's real gh configuration directory. */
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
    /** Answer from `next` from now on, every answer list starting again from its first. */
    setTable: (next) => {
      // Renamed in whole, and the uses cleared, as `gh-fixture.ts`'s `setTable` does: a gh the app
      // starts meanwhile reads one table or the other, never half of one.
      writeFileSync(`${tablePath}.next`, JSON.stringify(next));
      renameSync(`${tablePath}.next`, tablePath);
      rmSync(join(dir, "rvw-stand-in-used"), { recursive: true, force: true });
    },
    /** argv, stdin and pid of every run, in order, and for a run that hung, the child it started
     * (`sleeper`). The environment it recorded stays behind: it is the login shell's, built by
     * main, and nothing a scenario reports needs it. */
    calls: () =>
      records().map((record) =>
        Array.isArray(record.argv)
          ? { argv: record.argv, stdin: record.stdin ?? null, pid: record.pid }
          : { hanging: record.hanging, sleeper: record.sleeper ?? null },
      ),
    /** The environment of every run as the stand-in recorded it, for a check that reads one
     * variable and copies nothing of it into evidence. */
    environments: () =>
      records().flatMap((record) => (record.env === undefined ? [] : [record.env])),
  };
}

/** The exit code the stand-in gives `argv` with `stdin` when it answers from `table`: run once in
 * a directory of its own, so the scenario's record of calls holds only what the app asked. */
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

/** A stand-in answer of JSON with GitHub's content type. */
export function jsonAnswer(body) {
  return {
    status: 200,
    headers: { "content-type": "application/json; charset=utf-8" },
    body: JSON.stringify(body),
  };
}

/** A GraphQL answer: `{ data }`, as GitHub sends it. */
export function graphqlAnswer(data) {
  return jsonAnswer({ data });
}

/** A stand-in signed in to github.com as `STAND_IN_LOGIN`, answering `api`. Its review queue is
 * empty unless `api` says otherwise: every scenario that lands on the start screen with gh ready
 * asks for it, and one with no answer would draw a failure sentence over a page the scenario is not
 * about. */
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

/** `GET /repos/acme/widget/pulls/42`, trimmed to what main reads: open, by mira, from `feature`
 * into `main`, with `body` as its description. */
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

/** The stand-in key of GitHub's compare of two commits as JSON (`rest.ts`'s `getComparison`). */
export function compareEndpoint(base, head) {
  return `GET /repos/${PR.owner}/${PR.repo}/compare/${base}...${head}?per_page=1`;
}

/** The stand-in key of GitHub's diff of two commits (`rest.ts`'s `getComparisonDiff`). */
export function compareDiffEndpoint(base, head) {
  return `GET /repos/${PR.owner}/${PR.repo}/compare/${base}...${head}`;
}

/** The URL path and query `client.ts` builds for the inbox search, which the stand-in keys on. */
export function inboxEndpoint(reviewer) {
  const url = new URL("/search/issues", "https://api.github.com");
  url.searchParams.set("q", `is:pr is:open archived:false review-requested:${reviewer}`);
  url.searchParams.set("sort", "updated");
  url.searchParams.set("order", "desc");
  url.searchParams.set("per_page", "50");
  return `${url.pathname}${url.search}`;
}

// --- the review queue -------------------------------------------------------------------------

/** The stand-in key of the review queue (`src/main/github/queue.ts`). The stand-in keys GraphQL
 * by operation name and ignores the variables, which is enough here: the queue is one request. */
export const QUEUE_KEY = "POST graphql ReviewQueue";

/** One pull request of the queue's search, shaped as `REVIEW_QUEUE` asks for it (built from
 * GitHub's published schema, as `fixtures.ts`'s `queueNode` is). In the driver's repository unless
 * `owner`/`repo` say otherwise. `head` is the commit GitHub has as the head; `mine` is the
 * reader's latest review, `{ state, commit }` with GitHub's state (`APPROVED`, `CHANGES_REQUESTED`,
 * `COMMENTED`, `DISMISSED`, `PENDING`), or null for none; `requested` is whether a request for
 * their review is open now. */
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

/** The queue's answer for a table: the search holding `nodes` (from `queueNode`, or `{ kind:
 * "Issue" }` for a result that is no pull request), with GitHub's count of every match. */
export function queueAnswer(nodes, issueCount = nodes.length) {
  return graphqlAnswer({ search: { issueCount, nodes } });
}

// --- a pull request's conversation, for its history ------------------------------------------

/** The stand-in key of the conversation read (`src/main/github/conversation.ts`), which the history
 * a re-review's agent reads is written from. Keyed by operation alone, as the queue's is: a
 * scenario asks it for one pull request. */
export const CONVERSATION_KEY = "POST graphql PullRequestConversation";

/** One comment of a review thread, shaped as `PULL_REQUEST_CONVERSATION` asks for it (built from
 * GitHub's published schema, as `fixtures.ts`'s `conversationComment` is). `author` is a login, or
 * null for a deleted account; `bot` marks it a bot's; `mine` is GitHub's `viewerDidAuthor`. `id`
 * makes its address, the anchor GitHub gives a review comment on the driver's pull request. */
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

/** One review thread holding `comments` (from `conversationComment`). */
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

/** One review, with GitHub's state (`APPROVED`, `CHANGES_REQUESTED`, `COMMENTED`, `DISMISSED`, or
 * `PENDING`, which the history leaves out). */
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

/** The conversation's answer for a table: the driver's pull request, `head` as GitHub's head, its
 * `threads` and `reviews` (from the two builders above), every one of them read. */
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

// --- what gh was asked -----------------------------------------------------------------------

/** A constant's template literal in a source file, by name — the scripts cannot import
 * TypeScript, so the fixed forms are read off the files that fix them. */
export function sourceConstant(file, pattern) {
  const text = readFileSync(join(ROOT, file), "utf8");
  const match = pattern.exec(text);
  if (match?.[1] === undefined) {
    throw new Error(`${file} no longer has ${pattern}`);
  }
  return match[1];
}

/** Every document `graphql-documents.ts` holds, as the strings the app sends. */
function graphqlDocuments() {
  const text = readFileSync(join(ROOT, "src", "main", "github", "graphql-documents.ts"), "utf8");
  const documents = new Map();
  for (const match of text.matchAll(/^const (\w+) = `([^`]*)`;$/gmu)) {
    documents.set(match[2], match[1]);
  }
  return documents;
}

/** One document's text, by its constant's name in `graphql-documents.ts`. */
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

/** Whether `value` holds an `event` key anywhere — the field a submit takes. */
function hasEventKey(value) {
  if (Array.isArray(value)) {
    return value.some((item) => hasEventKey(item));
  }
  if (value !== null && typeof value === "object") {
    return Object.entries(value).some(([key, inner]) => key === "event" || hasEventKey(inner));
  }
  return false;
}

/** Each run of the stand-in held to the command lines `gh/call.ts`'s `ghArgv` can write, and each
 * GraphQL body to the documents in `graphql-documents.ts`: what the run was, or why it is none of
 * them. Read from the source, so a change there is a change here. */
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
      if (argv[4] === "POST") {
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
        // The one submit is the pinned document; a submit in any other body, or an `event` key
        // in the variables, is not one the app can send.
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
      const media = Object.entries(accept).find(
        ([, value]) => argv[6] === "-H" && argv[7] === `Accept: ${value}`,
      )?.[0];
      const fixed =
        argv[4] === "GET" &&
        argv[5] === "--include" &&
        media !== undefined &&
        argv[8] === "-H" &&
        argv[9] === `X-GitHub-Api-Version: ${apiVersion}`;
      let rest = argv.slice(10);
      if (rest[0] === "-H" && rest[1]?.startsWith("If-None-Match: ")) {
        rest = rest.slice(2);
      }
      if (media === "diff" && rest[0] === "--allow-escape-sequences") {
        rest = rest.slice(1);
      }
      const path = rest[1];
      if (
        !fixed ||
        rest.length !== 2 ||
        rest[0] !== "--" ||
        path === undefined ||
        !/^\/(?!\/)[!-~]*$/u.test(path) ||
        /[:{}#]/u.test(path)
      ) {
        return { kind: "refused", why: "a GET that is not the fixed form", argv };
      }
      return { kind: "get", media, path };
    });
}

/** The audit's checks, the same in every scenario that ran gh. */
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

// --- the app ---------------------------------------------------------------------------------

/** The environment the app starts with: this one, minus what would change how it runs or point
 * it at the reader's files, plus `extra` — which always carries the scenario's scratch `HOME`
 * (`app-drive.mjs`'s header says what follows it). `XDG_CONFIG_HOME` goes because git reads its
 * global config there before `~/.gitconfig`. `REVIEWER_DRIVE_BACKGROUND` keeps every launch off
 * the screen (`src/main/drive-background.ts`); it is set after `extra`, so no scenario can turn
 * it off. */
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

/** Launch with the recorders installed. `settings` are written over the keys of `settings.json`
 * (the one store main keeps at app level) and every other key a run before left there stays; a
 * relaunch that changes nothing passes none. */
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
    // Started, then something on the way to a usable window threw: the caller never gets the
    // app, so it is quit here, and how it went rides on the error for the scenario's report.
    const quitted = await quit(app);
    throw Object.assign(error instanceof Error ? error : new Error(String(error)), {
      quit: quitted,
    });
  }
}

/** The checks and recorders a launched app gets before a scenario may use it. */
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
    // Off screen whatever is called in main: main stands down at its own sites under
    // REVIEWER_DRIVE_BACKGROUND (`src/main/drive-background.ts`), and this covers code a scenario
    // evaluates in main itself. `showInactive` still draws a window, and `maximize` shows one.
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
    // Main's own message box (`agent-command/handlers.ts`'s `confirmInDialog`, which reaches it
    // through the module object at call time for this) is recorded and answered from
    // `dialogAnswers`, a scenario's queued presses (`answerDialogs`), else with its Cancel: no
    // sheet is ever drawn on a driven window, and nothing a scenario did not ask for is confirmed.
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

/** What main says about being on screen: whether the run is the background one, whether any
 * window is visible, and whether the Dock shows the app. */
export function offScreenState(app) {
  return app.evaluate(({ app: electronApp, BrowserWindow }) => ({
    background: process.env.REVIEWER_DRIVE_BACKGROUND === "1" && !electronApp.isPackaged,
    windows: BrowserWindow.getAllWindows().length,
    visibleWindows: BrowserWindow.getAllWindows().filter((window) => window.isVisible()).length,
    dockVisible: process.platform === "darwin" ? (electronApp.dock?.isVisible() ?? null) : null,
  }));
}

/** Throws unless the app is a background run with no window on screen and no Dock icon. Every
 * launch is checked twice, before its window exists and once the page is up, and the caller quits
 * an app that fails it: the driver runs on a machine where someone is working. Each passed check
 * is a line in the scenario's main log, so the log of a run says it stayed off screen. */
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

/** Queue the buttons main's next message boxes are answered with, by index (0 confirms the
 * command's dialog, 1 cancels it). */
export function answerDialogs(app, ...responses) {
  return app.evaluate((_modules, queued) => {
    globalThis.rig.dialogAnswers.push(...queued);
  }, responses);
}

/** The message boxes main has shown this launch, as recorded. */
export function dialogsShown(app) {
  return app.evaluate(() => [...globalThis.rig.dialogs]);
}

// --- what outlives the app ---------------------------------------------------------------------

/** Every process under `root` now, by `ps`: its pid, process group and executable, never its
 * arguments (a recorder's argv holds a pull request's title). */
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

/** The process group `pid` is in, or null when it is gone. */
export function groupOf(pid) {
  const asked = spawnSync("ps", ["-o", "pgid=", "-p", String(pid)], { encoding: "utf8" });
  const pgid = Number(asked.stdout.trim());
  return asked.status === 0 && pgid > 0 ? pgid : null;
}

/** Whether any process is left in the process group `pgid` leads. main starts gh, and the
 * reader's command, in a group of its own, so this is the leader and everything it started that
 * did not leave the group. */
export function isGroupAlive(pgid) {
  try {
    process.kill(-pgid, 0);
    return true;
  } catch {
    return false;
  }
}

/** How long the app's own helpers (GPU, renderer, network) are given to follow it out. */
const HELPERS_EXIT_MS = 10_000;

/** Of `processes`, those still alive once the helpers' grace is over. */
export async function stillAlive(processes) {
  const alive = () => processes.filter((entry) => isAlive(entry.pid));
  await until(() => alive().length === 0, HELPERS_EXIT_MS);
  return alive();
}

/** The URLs the app asked the OS to open after the first `since` of them. */
export function openedAfter(app, since) {
  return until(async () => {
    const seen = await recorded(app);
    return seen.opened.length > since ? seen.opened.slice(since) : null;
  });
}

/** Quit, then make sure the process is gone: SIGKILL if it outlives the grace. */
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

/** Click a menu item by its label path in main's application menu, as the reader would. */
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

/** A menu item by its id: its label and whether it is enabled, or null. */
export function menuItem(app, id) {
  return app.evaluate(({ Menu }, itemId) => {
    const item = Menu.getApplicationMenu()?.getMenuItemById(itemId);
    return item ? { label: item.label, enabled: item.enabled } : null;
  }, id);
}

/** Make the driven window the focused one, for the page and for main: `navigator.clipboard`
 * writes only from a focused document, and a menu item main sends "to the focused window" goes
 * nowhere without one. The window is never shown or focused for it (`prepareLaunched` makes both
 * no-ops, so the OS never focuses it). Chromium's focus emulation makes the page focused
 * as far as the page can tell, and main's `BrowserWindow.getFocusedWindow` is answered with the
 * driven window from here on, as the OS would answer it once the window had been focused. A
 * scenario about the OS moving focus between windows (`focus-refresh`) cannot run this way. */
export async function focusWindow(run) {
  await run.app.evaluate(({ BrowserWindow }) => {
    const driven = BrowserWindow.getAllWindows()[0] ?? null;
    BrowserWindow.getFocusedWindow = () => (driven?.isDestroyed() === false ? driven : null);
  });
  const devtools = await run.page.context().newCDPSession(run.page);
  await devtools.send("Emulation.setFocusEmulationEnabled", { enabled: true });
  return until(() => run.page.evaluate(() => document.hasFocus()), 5000);
}

// --- the reader's clipboard -------------------------------------------------------------------

/** The formats Electron's clipboard can read and write back as they were: text, HTML, RTF and a
 * PNG image. A bookmark (a URL with a title) lists as `text/uri-list`, which is also how a file
 * copied in Finder lists; it counts as restorable only when `readBookmark` gives a web address,
 * since what Finder copies is more than the URL Electron would write back. That mapping is read
 * off Chromium's macOS clipboard, not measured here. */
const RESTORABLE_FORMATS = new Set(["text/plain", "text/html", "text/rtf", "image/png"]);
const BOOKMARK_FORMAT = "text/uri-list";

/** What the clipboard holds, read in main: every format it names, and the contents of the ones
 * Electron can write back. Kept in memory only; the report never carries a content. */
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

/** The formats in `snapshot` Electron could not put back as they were. */
function unrestorable(snapshot) {
  return snapshot.formats.filter(
    (format) =>
      !RESTORABLE_FORMATS.has(format) &&
      !(format === BOOKMARK_FORMAT && /^https?:\/\//u.test(snapshot.bookmark.url)),
  );
}

/** Make the window's copies land somewhere other than the system clipboard: a list in the page
 * that `copiedText` reads. Every copy in the app goes through `navigator.clipboard.writeText`
 * (`PullRequestDialog.tsx`, `PullRequestMovedLine.tsx`, `CommentPostable.tsx`, `AgentPrompt.tsx`,
 * `GitHubConnection.tsx`, `DiffFileHeader.tsx`, `stores/review/curation.ts`). */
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

/** Hold the reader's clipboard for a scenario whose app copies, before the first copy:
 *
 * - `restore`: everything on it is something Electron can write back, so it is kept in memory and
 *   put back when the app quits (`releaseClipboard`), and the scenario reads what the app copied
 *   off the real clipboard.
 * - `untouched`: it holds a format Electron cannot write back (a file copied in Finder, an app's
 *   own type), so nothing writes to it at all. The window's copies go to a list in the page
 *   instead, the scenario reads them from there, and the report says the system clipboard was not
 *   checked. */
export async function holdClipboard(launched) {
  const snapshot = await snapshotClipboard(launched.app);
  const refused = unrestorable(snapshot);
  if (refused.length === 0) {
    return { mode: "restore", snapshot };
  }
  await recordCopiesInWindow(launched.page);
  return { mode: "untouched", formats: snapshot.formats, unrestorable: refused };
}

/** What a newly launched window needs for the hold already taken: an `untouched` clipboard stays
 * untouched across a relaunch. */
export async function keepHolding(held, launched) {
  if (held.mode === "untouched") {
    await recordCopiesInWindow(launched.page);
  }
}

/** The `<meta charset>` Chromium puts in front of HTML it reads off the macOS clipboard. */
const READ_META = /^<meta charset=['"]?utf-8['"]?>/iu;

/** HTML as Chromium reads it back can carry a `<meta charset>` it added on the way in, and more
 * than one when what it read had been written back by Chromium before. */
function comparableHtml(html) {
  let bare = html;
  while (READ_META.test(bare)) {
    bare = bare.replace(READ_META, "");
  }
  return bare;
}

/** Put a `restore` hold back, then read the clipboard again and compare every format and every
 * content. The report carries the formats and which fields differ, never a content. */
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
      // Only a format the clipboard listed is written back. Chromium's macOS `readHTML` falls back
      // to the plain string when the pasteboard holds no HTML, so a clipboard of plain text read
      // as non-empty HTML; written back, it gained a `text/html` it never had (measured: a run of
      // command-run on a plain-text clipboard reported formats `text/plain` before and
      // `text/html, text/plain` after).
      if (kept.formats.includes("text/html")) {
        // The read added a `<meta charset>` in front (`READ_META`); written back as read, every
        // restore would leave one more on the reader's clipboard. It goes, so the next read adds
        // it again and the clipboard holds what it held.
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
    // Whether the HTML read back is the very string read before, its `<meta charset>` included:
    // a boolean, never the content.
    htmlExact: after.html === before.html,
    formatsBefore: before.formats,
    formatsAfter: after.formats,
  };
}

/** Count the window's copies from now on, whichever clipboard they go to: `navigator.clipboard`'s
 * `writeText` wrapped so each call adds one and then does what it did. `copiesCounted` reads the
 * count: a press that must copy nothing is held to it, under either hold. */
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

/** Whether the system clipboard's text is `text` now, read in main: a yes or a no, never the
 * content. Null under an `untouched` hold, which reads nothing of it. */
export function clipboardHolds(launched, held, text) {
  if (held?.mode !== "restore") {
    return Promise.resolve(null);
  }
  return launched.app.evaluate(
    ({ clipboard }, expected) => clipboard.readText() === expected,
    text,
  );
}

/** The last text the app copied: off the system clipboard, or — for an `untouched` hold — from
 * the window's own list. */
export function copiedText(launched, held) {
  if (held?.mode === "untouched") {
    return launched.page.evaluate(() => globalThis.rigCopies?.at(-1) ?? "");
  }
  return clipboardText(launched.app);
}

function clipboardText(app) {
  return app.evaluate(({ clipboard }) => clipboard.readText());
}
