import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  DRAFT,
  PR,
  PR_ENDPOINT,
  auditGhCalls,
  clickMenu,
  clipboardText,
  compareDiffEndpoint,
  compareEndpoint,
  emitReview,
  focusWindow,
  git,
  graphqlAnswer,
  inboxEndpoint,
  jsonAnswer,
  makeRepo,
  openedAfter,
  pullRequestJson,
  signedInTable,
  until,
} from "./app-drive-lib.mjs";

// The scenarios with the most at stake in the GitHub work, driven in the built app with the
// stand-in gh as GitHub's API and a local bare repository as GitHub's git side
// (`app-drive.mjs`'s header has the rules every scenario keeps).
//
//   post-through-gh      a review of acme/widget#42 whose comments carry text for the author, gh
//                        ready. The stand-in serves every read posting makes — the pull request,
//                        GitHub's diff for the diff check, the pending-review lookup — and answers
//                        the two mutations with canned ids and addresses. Post on one card, then
//                        Post all for the rest; each Pending mark links to the address GitHub
//                        gave. Then the app is started again on the same userData and the marks
//                        are still there, links and all: the record persisted. One comment's file
//                        is left out of GitHub's diff, and the JSON says how the app treated it.
//   review-pull-request  File ▸ Review Pull Request… from the address to the prompt: the dialog
//                        shows what GitHub says of the pull request, finds the reader's checkout
//                        among the reviews the app knows, fetches and makes the worktree, and
//                        copies the prompt. On disk: the worktree where the flow documents it,
//                        detached at the pull request's head, and the reader's checkout the same
//                        as before — HEAD, branch, index, untracked files, every ref but the ones
//                        the flow writes.
//   fetch-new-commits    the same pull request, two commits on: a review of the worktree emitted
//                        by the real CLI, opened; the overview says it moved and offers Fetch new
//                        commits. With an uncommitted change in the worktree the fetch leaves both
//                        alone and says why; without it the worktree moves to the new head and
//                        the line offers the re-review prompt, which names the reviewed commit.
//                        Runs on review-pull-request's userData and worktree, or makes them itself
//                        through the app's own bridge when that scenario did not run first.
//
// **git's GitHub.** A bare repository holds `refs/pull/42/head` the way GitHub's does
// (`flow.test.ts` plays it the same way). The reader's checkout has origin
// `https://github.com/acme/widget.git`; the launched app alone is given a git config
// (`GIT_CONFIG_GLOBAL`) rewriting that address to the bare repository with
// `url.<file URL>.insteadOf`, so every fetch the app makes goes there and nowhere else.

/** The node ids and addresses the stand-in answers posting with. */
const PULL_REQUEST_NODE = "PR_kwDOacme42";
const PENDING_REVIEW_NODE = "PRR_kwDOpending1";
const THREADS = [1, 2, 3].map((n) => ({
  thread: `PRRT_kwDOthread${n}`,
  comment: `PRRC_kwDOcomment${n}`,
  url: `https://github.com/${PR.owner}/${PR.repo}/pull/${PR.number}#discussion_r900${n}`,
}));

const POST_LABEL = `Post to ${PR.owner}/${PR.repo}#${PR.number} as a pending draft`;
const PENDING_MARK = "Pending on GitHub";
const OUTSIDE_NOTE = "Not in GitHub's diff";

/** The file GitHub's diff, as the stand-in serves it, leaves out. */
const LEFT_OUT = "legacy.ts";

const DIFF_TYPE = "application/vnd.github.diff; charset=utf-8";

// --- post-through-gh ---------------------------------------------------------------------------

/** acme/widget#42 with a third file, `legacy.ts`, changed on the feature branch too. */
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

/** Four comments with text for the author; the last is on the file GitHub's diff leaves out. */
const POSTING_DRAFT = {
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

function postingFixture(fixtures) {
  const kept = fixtures.shared.get("posting");
  if (kept !== undefined) {
    return kept;
  }
  const repo = makePostingRepo(join(fixtures.scratch, "posting-widget"));
  const artifact = emitReview(fixtures.scratch, fixtures.rvwHome, repo, POSTING_DRAFT, [
    "--pr",
    `${PR.owner}/${PR.repo}#${PR.number}`,
  ]);
  // GitHub's diff of the reviewed commit, as git writes it, less the one file it is made to miss.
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

/** The reader's pending review as GitHub would answer it: none yet, or the one the first Post
 * started, holding that first comment. */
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

function postingTable({ repo, diff }) {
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
    "POST graphql AddPendingThread": THREADS.map((made) =>
      graphqlAnswer({
        addPullRequestReviewThread: {
          thread: {
            id: made.thread,
            comments: { nodes: [{ id: made.comment, state: "PENDING", url: made.url }] },
          },
        },
      }),
    ),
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

/** From the overview into the diff, where the cards are: `n`, the reading key for the next
 * comment (a review with no layers has no "Start reviewing", and the rail's file tree is the
 * trees library's own surface). Pressed again until the overview gives way, because the key is a
 * no-op until the session's diff has loaded, which the overview does not wait for. */
async function enterDiff(run) {
  const identity = run.page.locator('section[aria-label^="Pull request "]');
  const entered = await until(async () => {
    await run.page.keyboard.press("n");
    await run.page.waitForTimeout(300);
    return (await identity.count()) === 0;
  });
  // The way back and the comment stepper float over the bottom of the pane, over the cards a
  // click is meant for; the reader would put them away the same way.
  for (const name of ["Dismiss the way back to the overview", "Stop navigating comments"]) {
    const button = run.page.getByRole("button", { name });
    if ((await button.count()) > 0) {
      await button.first().click();
    }
  }
  return entered;
}

/** The posted marks on screen: whether each is a link (a button). The innermost element holding
 * exactly the mark's words is the mark; a tooltip's wrapper around it holds the same words. */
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

function countPendingMarks(page, count) {
  return until(async () => {
    const marks = await postedMarks(page);
    return marks.length === count ? marks : null;
  }, 20_000);
}

// --- review-pull-request and fetch-new-commits -------------------------------------------------

/** GitHub's git side and the reader's checkout of it, built once for both scenarios. */
function pullRequestFlow(fixtures) {
  const kept = fixtures.shared.get("flow");
  if (kept !== undefined) {
    return kept;
  }
  const root = join(fixtures.scratch, "pr-flow");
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

  // The reader's checkout: on a branch of their own with a commit, an uncommitted edit and an
  // untracked file — everything the flow must leave exactly as it was.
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
  // A review of it among the app's recents is how the app comes to know the checkout.
  emitReview(
    fixtures.scratch,
    fixtures.rvwHome,
    { path: reader, base: seed.base, head: mineHead },
    {
      overview: { title: "Mine", body: "A file of my own." },
      comments: [{ file: "mine.txt", side: "additions", startLine: 1, endLine: 1, body: "Mine." }],
      layers: [],
    },
    [],
  );

  const userData = join(root, "userData");
  const made = {
    seed,
    hub,
    gitconfig,
    reader: realpathSync(reader),
    userData,
    prHead: seed.head,
    mainSha: seed.base,
    worktree: join(
      realpathSync(root),
      "userData",
      "worktrees",
      PR.owner,
      `${PR.repo}-${PR.number}`,
    ),
  };
  fixtures.shared.set("flow", made);
  return made;
}

/** The reader's checkout as git reports it: what must be the same after the flow. */
function readerState(reader) {
  return {
    head: git(reader, "rev-parse", "HEAD"),
    branch: git(reader, "branch", "--show-current"),
    status: git(reader, "status", "--porcelain=v2", "--branch", "--untracked-files=all"),
    index: git(reader, "ls-files", "--stage"),
    uncommitted: readFileSync(join(reader, "widget.ts"), "utf8"),
    untracked: readFileSync(join(reader, "notes.txt"), "utf8"),
    refs: git(reader, "for-each-ref", "--format=%(refname) %(objectname)").split("\n"),
  };
}

/** The refs the flow documents writing: its own under `refs/rvw/`, and the base's remote-tracking
 * ref. */
function flowRef(line) {
  return line.startsWith("refs/rvw/") || line.startsWith("refs/remotes/origin/main ");
}

function sameReaderState(before, after) {
  const outside = (refs) => refs.filter((line) => !flowRef(line));
  const differs = Object.keys(before).filter((key) =>
    key === "refs"
      ? JSON.stringify(outside(before.refs)) !== JSON.stringify(outside(after.refs))
      : before[key] !== after[key],
  );
  return differs;
}

function flowEnv(fixtures) {
  return { GIT_CONFIG_GLOBAL: pullRequestFlow(fixtures).gitconfig, GIT_CONFIG_SYSTEM: "/dev/null" };
}

/** Two more commits on the pull request's head, pushed to GitHub's side. Answers the new head. */
function pushTwoCommits(flow) {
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

function worktreeHead(path) {
  return existsSync(path) ? git(path, "rev-parse", "HEAD") : null;
}

/** The moved line under the identity block: its text, once `predicate` holds of it. */
function movedLine(run, predicate, timeoutMs) {
  const identity = run.page.locator('section[aria-label^="Pull request "]').first();
  return until(async () => {
    const text = (await identity.count()) > 0 ? await identity.innerText() : "";
    return predicate(text) ? text : null;
  }, timeoutMs);
}

export const GITHUB_SCENARIOS = {
  "post-through-gh": {
    standIn: (fixtures) => postingTable(postingFixture(fixtures)),
    settings: (standIn) => ({ ghPath: standIn.path }),
    argv: (fixtures) => [postingFixture(fixtures).artifact],
    run: async (run) => {
      await run.page.locator('section[aria-label^="Pull request "]').first().waitFor();
      await enterDiff(run);
      const posts = run.page.getByRole("button", { name: POST_LABEL });
      // The diff check lands, and the comment on the file GitHub's diff leaves out says so.
      const outsideNote = await until(async () => {
        const notes = await run.page.getByText(OUTSIDE_NOTE, { exact: true }).count();
        return notes > 0 ? notes : null;
      });
      const offered = await until(async () => {
        const count = await posts.count();
        return count > 0 ? count : null;
      });
      run.observe("outsideNotes", outsideNote);
      run.observe("postButtonsOffered", offered);
      run.observe(
        "refusalForLineOutsideGitHubDiff",
        outsideNote !== null && offered === 3
          ? "not offered: the card says Not in GitHub's diff and draws no Post"
          : "offered Post",
      );
      run.check(
        `the ${LEFT_OUT} comment is not offered Post and says ${OUTSIDE_NOTE}; the other three are`,
        outsideNote === 1 && offered === 3,
        { outsideNote, offered },
      );
      await run.shot("before-post");

      await posts.first().click();
      const afterOne = await countPendingMarks(run.page, 1);
      run.observe("marksAfterPost", afterOne);
      run.check(
        "after Post, one card reads Pending on GitHub and its mark is a link",
        afterOne?.length === 1 && afterOne[0]?.link === true,
        afterOne,
      );
      await run.shot("after-post");
      if (afterOne !== null) {
        await run.page.getByRole("button", { name: PENDING_MARK }).first().click();
        const opened = await openedAfter(run.app, 0);
        run.observe("openedFromMark", opened);
        run.check(
          `clicking the mark asks the OS to open ${THREADS[0].url}`,
          opened?.length === 1 && opened[0] === THREADS[0].url,
          opened,
        );
      }

      const postAll = run.page.getByRole("button", { name: /^Post all \(\d+\)$/u });
      const postAllLabel = await postAll
        .first()
        .innerText()
        .catch(() => null);
      run.observe("postAllLabel", postAllLabel);
      run.check(
        "the rail offers Post all (2)",
        postAllLabel?.trim() === "Post all (2)",
        postAllLabel,
      );
      await postAll.first().click();
      const afterAll = await countPendingMarks(run.page, 3);
      run.observe("marksAfterPostAll", afterAll);
      run.check(
        "after Post all, three cards read Pending on GitHub, each mark a link, and no Post is left",
        afterAll?.every((mark) => mark.link) === true && (await posts.count()) === 0,
        afterAll,
      );
      await run.shot("after-post-all");

      const audit = auditGhCalls(run.standIn.calls());
      const mutations = audit.filter((entry) => entry.kind === "graphql" && entry.mutation);
      const byDocument = Object.fromEntries(
        ["START_PENDING_REVIEW", "ADD_PENDING_THREAD", "DELETE_PENDING_COMMENT"].map((name) => [
          name,
          mutations.filter((entry) => entry.document === name).length,
        ]),
      );
      run.observe("mutations", byDocument);
      run.check(
        "the clicks made one start and three threads, and nothing else that writes",
        byDocument.START_PENDING_REVIEW === 1 &&
          byDocument.ADD_PENDING_THREAD === 3 &&
          byDocument.DELETE_PENDING_COMMENT === 0,
        byDocument,
      );
      const threadPaths = mutations
        .filter((entry) => entry.document === "ADD_PENDING_THREAD")
        .map((entry) => entry.variables.path);
      run.observe("threadPaths", threadPaths);
      run.check(
        `no thread was asked for on ${LEFT_OUT}`,
        !threadPaths.includes(LEFT_OUT),
        threadPaths,
      );

      // The record is main's, on disk: a new app on the same userData shows the same marks.
      await run.relaunch();
      await run.page.locator('section[aria-label^="Pull request "]').first().waitFor();
      await enterDiff(run);
      const afterRelaunch = await countPendingMarks(run.page, 3);
      run.observe("marksAfterRelaunch", afterRelaunch);
      run.check(
        "after a relaunch, the three cards still read Pending on GitHub, each mark a link",
        afterRelaunch?.every((mark) => mark.link) === true,
        afterRelaunch,
      );
      await run.shot("after-relaunch");
      if (afterRelaunch !== null) {
        const marks = run.page.getByRole("button", { name: PENDING_MARK });
        for (let index = 0; index < 3; index += 1) {
          await marks.nth(index).click();
        }
        const opened = await until(async () => {
          const seen = await openedAfter(run.app, 0);
          return seen !== null && seen.length >= 3 ? seen : null;
        });
        run.observe("openedFromMarksAfterRelaunch", opened);
        run.check(
          "the three marks open the three addresses GitHub gave",
          JSON.stringify([...(opened ?? [])].toSorted()) ===
            JSON.stringify(THREADS.map((made) => made.url).toSorted()),
          opened,
        );
      }
    },
  },

  "review-pull-request": {
    clipboard: true,
    setup: (fixtures) => {
      const flow = pullRequestFlow(fixtures);
      fixtures.shared.set("readerBefore", readerState(flow.reader));
    },
    standIn: (fixtures) => {
      const flow = pullRequestFlow(fixtures);
      return signedInTable({
        [PR_ENDPOINT]: [jsonAnswer(pullRequestJson({ head: flow.prHead, baseSha: flow.mainSha }))],
        [`GET ${inboxEndpoint("@me")}`]: [
          jsonAnswer({ total_count: 0, incomplete_results: false, items: [] }),
        ],
      });
    },
    userData: (fixtures) => pullRequestFlow(fixtures).userData,
    env: flowEnv,
    settings: (standIn) => ({ ghPath: standIn.path }),
    run: async (run) => {
      const flow = pullRequestFlow(run.fixtures);
      const before = run.fixtures.shared.get("readerBefore");
      run.observe(
        "reviewPullRequestOpenedFromMenu",
        await clickMenu(run.app, ["File", "Review Pull Request…"]),
      );
      const dialog = run.page.getByRole("dialog");
      await dialog.waitFor();
      await dialog.locator("#pull-request-address").fill(`${PR.owner}/${PR.repo}#${PR.number}`);
      await dialog.getByRole("button", { name: "Find", exact: true }).click();

      const shown = await until(async () => {
        const text = await dialog.innerText();
        return text.includes(flow.reader) && text.includes("Retry the widget fetch") ? text : null;
      });
      run.observe("dialogAfterFind", shown?.split("\n").filter((line) => line !== "") ?? null);
      run.check(
        "the dialog shows the title, the author and the branches, and finds the reader's checkout",
        shown !== null &&
          shown.includes("mira") &&
          shown.includes("feature") &&
          shown.includes("main") &&
          shown.includes(`${flow.reader}`),
        shown,
      );
      const base = await dialog.locator("#pull-request-base").inputValue();
      run.observe("base", base);
      run.check("the base is prefilled main", base === "main", base);
      await run.shot("found");

      const focused = await focusWindow(run);
      run.observe("windowFocusedForCopy", focused);
      await dialog.getByRole("button", { name: "Fetch and make worktree" }).click();
      const made = await until(async () => {
        const text = await dialog.innerText();
        return text.includes("Worktree made at") && text.includes("On your clipboard")
          ? text
          : null;
      }, 60_000);
      const dialogText = await dialog.innerText();
      run.observe(
        "dialogAfterFetch",
        dialogText.split("\n").filter((line) => line !== ""),
      );
      run.check(
        "Fetch and make worktree succeeds and says the prompt is on the clipboard",
        made !== null,
        dialogText,
      );
      await run.shot("prepared");

      const copied = await clipboardText(run.app);
      run.observe("clipboardPrompt", copied);
      run.check(
        "the clipboard holds the prompt, naming the pull request and the worktree",
        copied.includes(`https://github.com/${PR.owner}/${PR.repo}/pull/${PR.number}`) &&
          copied.includes(flow.worktree),
        copied,
      );

      const head = worktreeHead(flow.worktree);
      const detached =
        head === null ? null : git(flow.worktree, "rev-parse", "--abbrev-ref", "HEAD");
      run.observe("worktree", { path: flow.worktree, head, detached, prHead: flow.prHead });
      run.check(
        "the worktree is at userData/worktrees/acme/widget-42, detached at the pull request's head",
        head === flow.prHead && detached === "HEAD",
        { head, detached },
      );

      const after = readerState(flow.reader);
      const differs = sameReaderState(before, after);
      run.observe("readerCheckout", {
        before,
        after,
        differs,
        refsAdded: after.refs.filter((line) => !before.refs.includes(line)),
      });
      run.check(
        "the reader's checkout has the same HEAD, branch, index, status, files and refs outside the flow's",
        differs.length === 0,
        differs,
      );
    },
  },

  "fetch-new-commits": {
    clipboard: true,
    standIn: (fixtures) => {
      const flow = pullRequestFlow(fixtures);
      // Answers until the new head is pushed; `run` swaps in the table that says it moved.
      return signedInTable({
        [PR_ENDPOINT]: [jsonAnswer(pullRequestJson({ head: flow.prHead, baseSha: flow.mainSha }))],
      });
    },
    userData: (fixtures) => pullRequestFlow(fixtures).userData,
    env: flowEnv,
    settings: (standIn) => ({ ghPath: standIn.path }),
    run: async (run) => {
      const flow = pullRequestFlow(run.fixtures);
      // review-pull-request's worktree, or one made now by the app's own flow.
      let reviewed = worktreeHead(flow.worktree);
      run.observe("worktreeFromReviewPullRequest", reviewed !== null);
      if (reviewed === null) {
        const prepared = await run.page.evaluate(
          (request) => window.reviewer.preparePullRequest(request),
          {
            pullRequest: PR,
            checkout: { repoPath: flow.reader, remote: "origin" },
            base: "main",
          },
        );
        run.observe("preparedThroughBridge", prepared);
        reviewed = worktreeHead(flow.worktree);
      }
      if (reviewed !== flow.prHead) {
        run.observe("cannotDrive", "no worktree at the pull request's head to start from");
        run.check("a worktree at the pull request's head to start from", false, reviewed);
        return;
      }

      const newHead = pushTwoCommits(flow);
      run.standIn.setTable(
        signedInTable({
          [PR_ENDPOINT]: [jsonAnswer(pullRequestJson({ head: newHead, baseSha: flow.mainSha }))],
          [compareEndpoint(reviewed, newHead)]: [
            jsonAnswer({ status: "ahead", ahead_by: 2, behind_by: 0, commits: [], files: [] }),
          ],
        }),
      );
      const artifact = emitReview(
        run.fixtures.scratch,
        run.fixtures.rvwHome,
        { path: flow.worktree, base: flow.mainSha, head: reviewed },
        DRAFT,
        ["--pr", `${PR.owner}/${PR.repo}#${PR.number}`],
      );
      run.observe("heads", { reviewed, newHead });
      await run.relaunch({ argv: [artifact] });

      const moved = await movedLine(run, (text) => text.includes("Fetch new commits"));
      run.observe("movedLine", moved);
      run.check(
        "the overview says mira pushed 2 commits since this review and offers Fetch new commits",
        moved?.includes("mira pushed 2 commits since this review.") === true,
        moved,
      );
      await run.shot("moved");
      const fetchButton = run.page.getByRole("button", { name: "Fetch new commits" });

      // The refusal: an uncommitted change in the worktree.
      const file = join(flow.worktree, "widget.ts");
      const clean = readFileSync(file, "utf8");
      const dirty = `${clean}// the reader's own edit\n`;
      writeFileSync(file, dirty);
      await fetchButton.click();
      const refusal = await until(async () => {
        const status = run.page.locator('section[aria-label^="Pull request "] [role="status"]');
        return (await status.count()) > 0 ? (await status.first().innerText()).trim() : null;
      }, 60_000);
      const afterRefusal = { head: worktreeHead(flow.worktree), file: readFileSync(file, "utf8") };
      run.observe("refusal", { sentence: refusal, ...afterRefusal });
      run.check(
        "with an uncommitted change, Fetch leaves the worktree and the change as they were and says why",
        refusal !== null &&
          refusal.length > 0 &&
          afterRefusal.head === reviewed &&
          afterRefusal.file === dirty,
        { refusal, ...afterRefusal },
      );
      await run.shot("refused");

      writeFileSync(file, clean);
      await fetchButton.click();
      const fetched = await movedLine(
        run,
        (text) =>
          text.includes("Fetched — this review is still of") &&
          text.includes("Copy re-review prompt"),
        60_000,
      );
      run.observe("fetchedLine", fetched);
      run.check(
        "after Fetch, the line says the review is still of the old commit and offers Copy re-review prompt",
        fetched?.includes(`Fetched — this review is still of ${reviewed.slice(0, 7)}`) === true,
        fetched,
      );
      const movedTo = worktreeHead(flow.worktree);
      run.observe("worktreeHeadAfterFetch", movedTo);
      run.check("the worktree is now at the new head", movedTo === newHead, movedTo);
      await run.shot("fetched");

      const focused = await focusWindow(run);
      run.observe("windowFocusedForCopy", focused);
      await run.page.getByRole("button", { name: "Copy re-review prompt" }).click();
      await run.page.getByRole("button", { name: "Copied" }).first().waitFor();
      const prompt = await clipboardText(run.app);
      run.observe("reReviewPrompt", prompt);
      run.check(
        "the copied re-review prompt names the reviewed commit",
        prompt.includes(reviewed),
        prompt,
      );
    },
  },
};
