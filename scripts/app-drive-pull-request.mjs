import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  clickMenu,
  compareEndpoint,
  connectionSentence,
  DRAFT,
  emitReview,
  focusWindow,
  git,
  graphqlAnswer,
  graphqlDocument,
  jsonAnswer,
  openedAfter,
  PR,
  PR_ENDPOINT,
  pullRequestJson,
  recorded,
  signedInTable,
  STAND_IN_LOGIN,
  standInExit,
  until,
} from "./app-drive-lib.mjs";
import {
  BAD_CREDENTIALS,
  CONNECTED,
  countPendingMarks,
  FOCUS_REFRESH_MS,
  gitEnvOf,
  leaveAndReturn,
  makePullRequestFlow,
  MIN_WINDOW,
  PENDING_REVIEW_NODE,
  pendingRows,
  postingFixture,
  postingTable,
  pushTwoCommits,
  QUIET_MS,
  readIfThere,
  summaryEntry,
  THREADS,
  worktreeHead,
} from "./app-drive-fixtures.mjs";

function pullRequestFlow(fixtures) {
  const kept = fixtures.shared.get("flow");
  if (kept !== undefined) {
    return kept;
  }
  const made = makePullRequestFlow(fixtures, "pr-flow", fixtures.rvwHome);
  fixtures.shared.set("flow", made);
  return made;
}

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
  return gitEnvOf(pullRequestFlow(fixtures));
}

function movedLine(run, predicate, timeoutMs) {
  const identity = run.page.locator('section[aria-label^="Pull request "]').first();
  return until(async () => {
    const text = (await identity.count()) > 0 ? await identity.innerText() : "";
    return predicate(text) ? text : null;
  }, timeoutMs);
}

function calloutInk(page) {
  return page.evaluate(() => {
    const glyph = document.querySelector(
      'section[aria-label^="Pull request "] svg.lucide-triangle-alert',
    );
    const callout = glyph?.closest("div") ?? null;
    if (callout === null) {
      return null;
    }
    const words = [...callout.querySelectorAll("*")].filter(
      (element) =>
        element.closest("button") === null &&
        [...element.childNodes].some(
          (node) => node.nodeType === Node.TEXT_NODE && (node.textContent ?? "").trim() !== "",
        ),
    );
    return {
      callout: getComputedStyle(callout).color,
      words: [...new Set(words.map((element) => getComputedStyle(element).color))],
    };
  });
}

async function checkCalloutInk(run, state) {
  const ink = await calloutInk(run.page);
  run.observe(`calloutInk:${state}`, ink);
  run.check(
    `${state}: every word in the moved callout is the normal foreground; only the glyph is amber`,
    ink !== null && ink.words.length === 1 && ink.words[0] === ink.callout,
    ink,
  );
}

const ACTIVITY_KEY = "POST graphql PullRequestActivity";

const IDENTITY = `section[aria-label="Pull request ${PR.owner}/${PR.repo} #${PR.number}"]`;

const PR_URL = `https://github.com/${PR.owner}/${PR.repo}/pull/${PR.number}`;

const PUSHED_HEAD = "f".repeat(40);

const DESCRIPTION_COMMENT = "Thanks for the pull request! Say what it changes and why.";

const DESCRIPTION_LINK = {
  text: "retry guide",
  href: "https://github.com/acme/handbook/blob/main/retry.md",
};

const DESCRIPTION_IMAGE = {
  alt: "Retry timeline",
  src: "https://github.com/user-attachments/assets/retry-timeline.png",
};

const DESCRIPTION = [
  `<!-- ${DESCRIPTION_COMMENT} -->`,
  "## Why",
  "",
  `The widget fetch fails on a flaky network. The [${DESCRIPTION_LINK.text}](${DESCRIPTION_LINK.href}) says three tries.`,
  "",
  `![${DESCRIPTION_IMAGE.alt}](${DESCRIPTION_IMAGE.src})`,
  "",
].join("\n");

function checkRun(name, conclusion, id) {
  return {
    kind: "CheckRun",
    name,
    status: "COMPLETED",
    conclusion,
    url: `https://github.com/${PR.owner}/${PR.repo}/runs/${id}`,
  };
}

const FAILING_RUNS = [
  checkRun("build", "SUCCESS", 1),
  checkRun("lint", "SUCCESS", 2),
  checkRun("e2e (linux)", "FAILURE", 3),
  checkRun("typecheck", "FAILURE", 4),
];

const PASSING_RUNS = FAILING_RUNS.map((run) => ({ ...run, conclusion: "SUCCESS" }));

function rollup(state, runs) {
  const counts = new Map();
  for (const run of runs) {
    counts.set(run.conclusion, (counts.get(run.conclusion) ?? 0) + 1);
  }
  return {
    state,
    contexts: {
      totalCount: runs.length,
      checkRunCountsByState: [...counts].map(([conclusion, count]) => ({
        state: conclusion,
        count,
      })),
      statusContextCountsByState: [],
      nodes: runs,
    },
  };
}

function review(login, state) {
  return { state, submittedAt: "2026-12-06T10:15:00Z", author: { kind: "User", login } };
}

function thread({ resolved, path, line, login, commit, discussion }) {
  return {
    isResolved: resolved,
    isOutdated: false,
    path,
    diffSide: "RIGHT",
    line,
    startLine: null,
    originalLine: line,
    originalStartLine: null,
    comments: {
      nodes: [
        {
          url: `${PR_URL}#discussion_r${discussion}`,
          author: { kind: "User", login },
          originalCommit: { oid: commit },
        },
      ],
    },
  };
}

function activityData({ head, reviewedHead, statusCheckRollup }) {
  return {
    repository: {
      pullRequest: {
        headRefOid: head,
        commits: { nodes: [{ commit: { oid: head, statusCheckRollup } }] },
        latestOpinionatedReviews: {
          nodes: [review("lee", "APPROVED"), review("kim", "CHANGES_REQUESTED")],
        },
        latestReviews: {
          nodes: [review("lee", "APPROVED"), review("kim", "CHANGES_REQUESTED")],
        },
        reviewRequests: { nodes: [{ requestedReviewer: { kind: "Team", name: "platform" } }] },
        reviewThreads: {
          totalCount: 2,
          nodes: [
            thread({
              resolved: false,
              path: "retry.ts",
              line: 6,
              login: "lee",
              commit: reviewedHead,
              discussion: 5001,
            }),
            thread({
              resolved: true,
              path: "widget.ts",
              line: 4,
              login: "kim",
              commit: reviewedHead,
              discussion: 5002,
            }),
          ],
        },
        closingIssuesReferences: {
          nodes: [
            {
              number: 470,
              title: "Uploads fail on a flaky network",
              url: `https://github.com/${PR.owner}/${PR.repo}/issues/470`,
              repository: { nameWithOwner: `${PR.owner}/${PR.repo}` },
            },
            {
              number: 12,
              title: "Write the retry guide",
              url: `https://github.com/${PR.owner}/handbook/issues/12`,
              repository: { nameWithOwner: `${PR.owner}/handbook` },
            },
          ],
        },
      },
    },
  };
}

const WITHHELD_PATH = [
  "repository",
  "pullRequest",
  "commits",
  "nodes",
  0,
  "commit",
  "statusCheckRollup",
];

function withheldAnswer(data) {
  return jsonAnswer({
    data,
    errors: [
      {
        type: "FORBIDDEN",
        path: WITHHELD_PATH,
        locations: [{ line: 7, column: 9 }],
        message: "Resource not accessible by personal access token",
      },
    ],
  });
}

function activityTable({ head, base, activity, extra = {} }) {
  return signedInTable({
    [PR_ENDPOINT]: [jsonAnswer(pullRequestJson({ head, baseSha: base, body: DESCRIPTION }))],
    [ACTIVITY_KEY]: [activity],
    ...extra,
  });
}

function failingTable(fixtures) {
  const { head, base } = fixtures.repo;
  return activityTable({
    head,
    base,
    activity: graphqlAnswer(
      activityData({
        head,
        reviewedHead: head,
        statusCheckRollup: rollup("FAILURE", FAILING_RUNS),
      }),
    ),
  });
}

function withheldTable(fixtures) {
  const { head, base } = fixtures.repo;
  return activityTable({
    head,
    base,
    activity: withheldAnswer(activityData({ head, reviewedHead: head, statusCheckRollup: null })),
  });
}

function identityLines(page) {
  return page.evaluate((selector) => {
    const section = document.querySelector(selector);
    if (section === null) {
      return null;
    }
    const links = (root) =>
      [...root.querySelectorAll("a")].map((anchor) => ({
        text: anchor.textContent?.trim() ?? "",
        href: anchor.getAttribute("href"),
      }));
    const fold = section.querySelector("button[aria-expanded]");
    const body = fold?.parentElement?.querySelector(":scope > div") ?? null;
    return {
      text: section.innerText,
      rows: [...section.querySelectorAll("p, li")].map((row) => ({
        text: row.textContent?.trim() ?? "",
        links: links(row),
      })),
      fold:
        fold === null
          ? null
          : {
              label: fold.textContent?.trim() ?? "",
              expanded: fold.getAttribute("aria-expanded"),
              body:
                body === null
                  ? null
                  : {
                      text: body.textContent ?? "",
                      html: body.innerHTML,
                      headings: [...body.querySelectorAll("h1, h2, h3, h4, h5, h6")].map(
                        (heading) => ({
                          level: heading.tagName,
                          text: heading.textContent?.trim() ?? "",
                        }),
                      ),
                      links: links(body),
                      images: body.querySelectorAll("img").length,
                    },
            },
    };
  }, IDENTITY);
}

function rowStarting(lines, lead) {
  return lines?.rows.find((row) => row.text.startsWith(lead));
}

function onGitHub(url) {
  try {
    const parsed = new URL(url);
    return (
      parsed.protocol === "https:" &&
      parsed.hostname === "github.com" &&
      parsed.username === "" &&
      parsed.password === ""
    );
  } catch {
    return false;
  }
}

const ACTIVITY_DOCUMENT = graphqlDocument("PULL_REQUEST_ACTIVITY");

function activityCalls(standIn) {
  const runs = standIn.calls().filter((call) => Array.isArray(call.argv));
  const queries = runs
    .filter((call) => call.argv.at(-1) === "graphql")
    .map((call) => {
      let body = null;
      try {
        body = JSON.parse(call.stdin ?? "");
      } catch {}
      return { argv: call.argv, body };
    })
    .filter((call) => /^query PullRequestActivity\b/u.test(call.body?.query ?? ""))
    .map(({ argv, body }) => ({
      argv,
      onStdin: argv.join(" ").endsWith("--input - graphql"),
      isTheConstant: body.query === ACTIVITY_DOCUMENT,
      variables: body.variables,
    }));
  const pullRequestReads = runs.filter(
    (call) => call.argv.at(-1) === `/repos/${PR.owner}/${PR.repo}/pulls/${PR.number}`,
  ).length;
  return { queries, pullRequestReads, runs: runs.length };
}

function checkActivityQueries(run, count) {
  const seen = activityCalls(run.standIn);
  run.observe("activityQueries", seen.queries);
  run.check(
    `exactly ${count} activity ${count === 1 ? "query" : "queries"} went to gh, on stdin through --input -, holding graphql-documents.ts's PULL_REQUEST_ACTIVITY byte for byte, about ${PR.owner}/${PR.repo}#${PR.number}`,
    seen.queries.length === count &&
      seen.queries.every(
        (query) =>
          query.onStdin &&
          query.isTheConstant &&
          JSON.stringify(query.variables) ===
            JSON.stringify({ owner: PR.owner, repo: PR.repo, number: PR.number }),
      ),
    seen.queries,
  );
  return seen;
}

function activityShown(run, lead) {
  return until(async () => {
    const lines = await identityLines(run.page);
    return rowStarting(lines, lead) === undefined ? null : lines;
  });
}

async function openFromIdentity(run, names) {
  const centres = await run.page.evaluate(
    ([selector, wanted]) => {
      const anchors = [...(document.querySelector(selector)?.querySelectorAll("a") ?? [])];
      return wanted.map((name) => {
        const anchor = anchors.find((candidate) => candidate.textContent?.trim() === name);
        const rect = anchor?.getBoundingClientRect();
        return rect === undefined
          ? null
          : { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
      });
    },
    [IDENTITY, names],
  );
  const opened = {};
  for (const [index, name] of names.entries()) {
    const centre = centres[index];
    if (centre === null || centre === undefined) {
      opened[name] = null;
      continue;
    }
    const before = (await recorded(run.app)).opened.length;
    await run.page.mouse.click(centre.x, centre.y);
    const urls = await openedAfter(run.app, before);
    opened[name] = urls?.length === 1 ? urls[0] : urls;
  }
  return opened;
}

function checkActivityRows(run, lines) {
  checkActivityItems(run, lines);
  const gone = ["Closes", "#470", "handbook#12", "retry.ts:6", "Waiting on"].filter(
    (words) => lines?.text.includes(words) === true,
  );
  run.check(
    "the block draws no closing issues, no note on the conversation where the review comments, and nobody still waited on outside a tooltip",
    lines !== null && gone.length === 0,
    gone,
  );
  run.check(
    "the description fold is drawn closed, labelled mira's description",
    lines?.fold?.label === "mira's description" &&
      lines.fold.expanded === "false" &&
      lines.fold.body === null,
    lines?.fold ?? null,
  );
}

function checkActivityItems(run, lines) {
  const reviewers = rowStarting(lines, "kim requested changes");
  run.check(
    "the reviewers item reads kim requested changes, lee approved, and is no link",
    reviewers?.text === "kim requested changes, lee approved" && reviewers.links.length === 0,
    reviewers ?? lines?.rows,
  );
  const conversations = rowStarting(lines, "1 open conversation");
  run.check(
    `the conversations item reads 1 open conversation and links ${PR_URL}`,
    conversations?.text === "1 open conversation" &&
      conversations.links.length === 1 &&
      conversations.links[0].href === PR_URL,
    conversations ?? lines?.rows,
  );
}

function askedSoFar(run) {
  const { queries, pullRequestReads } = activityCalls(run.standIn);
  return { activityQueries: queries.length, pullRequestReads };
}

function compareReads(run, base, head) {
  const path = compareEndpoint(base, head).slice("GET ".length);
  return run.standIn.calls().filter((call) => Array.isArray(call.argv) && call.argv.at(-1) === path)
    .length;
}

const SERVER_ERROR = {
  status: 502,
  headers: { "content-type": "application/json; charset=utf-8" },
  body: JSON.stringify({ message: "Server Error" }),
};

const REFRESH_FAILED = "Couldn't refresh from GitHub: GitHub is having trouble.";

function refreshTable(fixtures, { checks, reviewState }) {
  const posting = postingFixture(fixtures);
  const { head } = posting.repo;
  const table = postingTable(posting);
  return {
    ...table,
    api: {
      ...table.api,
      [ACTIVITY_KEY]: [
        graphqlAnswer(
          activityData({
            head,
            reviewedHead: head,
            statusCheckRollup: rollup(checks, checks === "SUCCESS" ? PASSING_RUNS : FAILING_RUNS),
          }),
        ),
      ],
      "POST graphql PostedReviews": [
        graphqlAnswer({
          nodes: [
            {
              id: PENDING_REVIEW_NODE,
              state: reviewState,
              comments: {
                pageInfo: { hasNextPage: false },
                nodes: THREADS.map((made) => ({ id: made.comment })),
              },
            },
          ],
        }),
      ],
    },
  };
}

function postedReviewReads(run) {
  return run.standIn.calls().filter((call) => {
    try {
      return /^query PostedReviews\b/u.test(JSON.parse(call.stdin ?? "").query ?? "");
    } catch {
      return false;
    }
  }).length;
}

const DARK_THEME = "pierre-dark";

const ON_CLIPBOARD = "Paste it into your agent.";

function resultInView(page) {
  return page.evaluate(() => {
    const row = document.getElementById("pull-request-result");
    let body = row?.parentElement ?? null;
    while (body !== null && getComputedStyle(body).overflowY !== "auto") {
      body = body.parentElement;
    }
    if (row === null || body === null) {
      return null;
    }
    const shown = body.getBoundingClientRect();
    const drawn = row.getBoundingClientRect();
    const inView = drawn.top >= shown.top && drawn.bottom <= shown.bottom;
    const clipped = [...row.querySelectorAll("p")].some(
      (line) => line.scrollWidth > line.clientWidth + 1,
    );
    return {
      inView: inView && !clipped,
      clipped,
      text: row.innerText.split("\n").filter((line) => line.trim() !== ""),
      row: { top: Math.round(drawn.top), bottom: Math.round(drawn.bottom) },
      body: { top: Math.round(shown.top), bottom: Math.round(shown.bottom) },
    };
  });
}

export const PULL_REQUEST_SCENARIOS = {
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
      });
    },
    userData: (fixtures) => pullRequestFlow(fixtures).userData,
    env: flowEnv,
    settings: () => ({}),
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
        return text.includes("remote origin") && text.includes("Retry the widget fetch")
          ? text
          : null;
      });
      run.observe("dialogAfterFind", shown?.split("\n").filter((line) => line !== "") ?? null);
      run.check(
        "the dialog names the pull request, shows its title, author and branches, and drops the Checkout of heading",
        shown !== null &&
          shown.includes(`${PR.owner}/${PR.repo} #${PR.number}`) &&
          shown.includes("mira") &&
          shown.includes("feature") &&
          shown.includes("main") &&
          !/checkout of/iu.test(shown),
        shown,
      );
      const checkoutLine = await run.page.evaluate(() => {
        const line = document.getElementById("pull-request-checkout");
        if (line === null) {
          return null;
        }
        const style = getComputedStyle(line);
        return {
          text: line.textContent ?? "",
          lines: Math.round(
            line.getBoundingClientRect().height / Number(style.lineHeight.replace("px", "")),
          ),
        };
      });
      const readerFolders = flow.reader.split("/").filter((folder) => folder !== "");
      run.observe("checkoutLine", { ...checkoutLine, reader: flow.reader });
      run.check(
        "the dialog finds the reader's checkout and draws its path on one line, the middle cut",
        checkoutLine !== null &&
          checkoutLine.lines === 1 &&
          checkoutLine.text.startsWith(`/${readerFolders[0]}/`) &&
          checkoutLine.text.endsWith(`/${readerFolders.at(-1)} remote origin`) &&
          (flow.reader.length <= 44 || checkoutLine.text.includes("…")),
        checkoutLine,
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
        return text.includes("Worktree made at") && text.includes(ON_CLIPBOARD) ? text : null;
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
      const copiedSaid = (made ?? dialogText).match(/\bCopied\b/gu)?.length ?? 0;
      run.observe("copiedSaid", copiedSaid);
      run.check(
        "Copied is said once, by the button, and the sentence beside it does not repeat it",
        made !== null && copiedSaid === 1,
        copiedSaid,
      );
      await run.shot("prepared");
      const prepared = await resultInView(run.page);
      const shortHead = flow.prHead.slice(0, 7);
      run.observe("result", prepared);
      run.check(
        "the result names the seven-character head, offers no Open on GitHub, and folds the prompt behind Show prompt",
        prepared !== null &&
          prepared.text.some((line) => line.includes(`at ${shortHead}.`)) &&
          !prepared.text.some((line) => line.includes(flow.prHead.slice(0, 8))) &&
          !prepared.text.some((line) => line.includes("Open on GitHub")) &&
          prepared.text.includes("Show prompt") &&
          !prepared.text.some((line) => line.includes("https://github.com/")),
        prepared?.text ?? null,
      );
      await dialog.getByRole("button", { name: "Show prompt" }).click();
      const unfolded = await resultInView(run.page);
      run.check(
        "Show prompt draws the prompt, naming the pull request",
        unfolded?.text.some((line) =>
          line.includes(`https://github.com/${PR.owner}/${PR.repo}/pull/${PR.number}`),
        ) === true,
        unfolded?.text ?? null,
      );
      const hideLabel = await dialog.getByRole("button", { name: "Hide prompt" }).count();
      run.observe("foldLabelWhileShown", hideLabel === 1 ? "Hide prompt" : "not Hide prompt");
      run.check("while the prompt is shown its fold reads Hide prompt", hideLabel === 1, hideLabel);
      await run.shot("prompt-shown");
      await dialog.getByRole("button", { name: "Hide prompt" }).click();

      const copied = await run.copiedText();
      run.observe("clipboardPrompt", copied);
      run.check(
        "the clipboard holds the prompt, naming the pull request and the worktree",
        copied.includes(`https://github.com/${PR.owner}/${PR.repo}/pull/${PR.number}`) &&
          copied.includes(flow.worktree),
        copied,
      );
      run.check(
        "the prompt names the pull request's history file, written when the prompt was built",
        copied.includes(`read "${flow.history}"`) && existsSync(flow.history),
        { history: flow.history, written: existsSync(flow.history) },
      );
      run.check(
        "Show prompt drew the very text that was copied",
        unfolded?.text.includes(copied) === true,
        unfolded?.text ?? null,
      );
      run.saveText("prompt.txt", copied);
      run.saveText("history.md", readIfThere(flow.history) ?? "");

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

      const atDriverSize = await resultInView(run.page);
      run.observe("resultAtDriverSize", atDriverSize);
      run.check(
        "after the fetch, the whole result is in the dialog's view",
        atDriverSize?.inView === true,
        atDriverSize,
      );
      await run.app.evaluate(({ BrowserWindow }, size) => {
        BrowserWindow.getAllWindows()[0]?.setSize(size.width, size.height);
      }, MIN_WINDOW);
      await dialog.getByRole("button", { name: "Fetch and make worktree" }).click();
      const again = await until(async () => {
        const text = await dialog.innerText();
        return text.includes(ON_CLIPBOARD) && !text.includes("Fetching") ? text : null;
      }, 60_000);
      const atMinimum =
        again === null
          ? null
          : await until(async () => {
              const seen = await resultInView(run.page);
              return seen?.inView === true ? seen : null;
            });
      const seenAtMinimum = atMinimum ?? (await resultInView(run.page));
      run.observe("resultAtMinimumSize", seenAtMinimum);
      run.check(
        `fetched again at the minimum window size (${MIN_WINDOW.width}×${MIN_WINDOW.height}), the whole result, worktree and clipboard sentence, is in view`,
        seenAtMinimum?.inView === true,
        seenAtMinimum,
      );
      await run.shot("prepared-minimum-size");
    },
  },
  "fetch-new-commits": {
    clipboard: true,
    standIn: (fixtures) => {
      const flow = pullRequestFlow(fixtures);
      return signedInTable({
        [PR_ENDPOINT]: [jsonAnswer(pullRequestJson({ head: flow.prHead, baseSha: flow.mainSha }))],
      });
    },
    userData: (fixtures) => pullRequestFlow(fixtures).userData,
    env: flowEnv,
    settings: () => ({}),
    run: async (run) => {
      const flow = pullRequestFlow(run.fixtures);
      let reviewed = worktreeHead(flow.worktree);
      run.observe("worktreeFromReviewPullRequest", reviewed !== null);
      if (reviewed === null) {
        const prepared = await run.page.evaluate(
          (request) =>
            window.reviewer.preparePullRequest({ ...request, operation: crypto.randomUUID() }),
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
        {
          scratch: run.fixtures.scratch,
          rvwHome: run.fixtures.rvwHome,
          repo: { path: flow.worktree, base: flow.mainSha, head: reviewed },
        },
        DRAFT,
        ["--pr", `${PR.owner}/${PR.repo}#${PR.number}`],
      );
      run.observe("heads", { reviewed, newHead });
      await run.relaunch({ argv: [artifact] });

      const moved = await movedLine(run, (text) => text.includes("Fetch new commits"));
      run.observe("movedLine", moved);
      run.check(
        "the Summary says 2 commits were pushed after this review and offers Fetch new commits",
        moved?.includes("2 commits were pushed after this review.") === true,
        moved,
      );
      await checkCalloutInk(run, "moved");
      await run.shot("moved");
      const fetchButton = run.page.getByRole("button", { name: "Fetch new commits" });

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
      run.check(
        `the refusal names the worktree by its pull request, says what to do, and leaves its path to the tooltip`,
        refusal?.includes(
          `The worktree for #${PR.number} has changes of yours, so Reviewer left it as it is. Commit, stash or discard them there, then fetch again.`,
        ) === true && !refusal.includes(flow.worktree),
        refusal,
      );
      await checkCalloutInk(run, "refused");
      await run.shot("refused");

      writeFileSync(file, clean);
      await fetchButton.click();
      const fetched = await movedLine(
        run,
        (text) =>
          text.includes("The worktree now has the new commits.") &&
          text.includes("Copy re-review prompt"),
        60_000,
      );
      run.observe("fetchedLine", fetched);
      run.check(
        "after Fetch, the callout says the worktree has the new commits and the review is still of the old one, and offers Copy re-review prompt",
        fetched?.includes(
          `The worktree now has the new commits. This review is still of ${reviewed.slice(0, 7)}.`,
        ) === true,
        fetched,
      );
      const movedTo = worktreeHead(flow.worktree);
      run.observe("worktreeHeadAfterFetch", movedTo);
      run.check("the worktree is now at the new head", movedTo === newHead, movedTo);
      await checkCalloutInk(run, "fetched");
      await run.shot("fetched");

      const focused = await focusWindow(run);
      run.observe("windowFocusedForCopy", focused);
      const historyBefore = existsSync(flow.history) ? statSync(flow.history).mtimeMs : null;
      await run.page.getByRole("button", { name: "Copy re-review prompt" }).click();
      await run.page.getByRole("button", { name: "Copied" }).first().waitFor();
      const prompt = await run.copiedText();
      run.observe("reReviewPrompt", prompt);
      run.check(
        "the copied re-review prompt names the reviewed commit",
        prompt.includes(reviewed),
        prompt,
      );
      run.check(
        "the copied re-review prompt names the pull request's history file, written for it",
        prompt.includes(`read "${flow.history}"`) &&
          existsSync(flow.history) &&
          statSync(flow.history).mtimeMs !== historyBefore,
        { history: flow.history, before: historyBefore, written: existsSync(flow.history) },
      );
      run.saveText("prompt.txt", prompt);
      run.saveText("history.md", readIfThere(flow.history) ?? "");
    },
  },
  "pr-activity": {
    standIn: failingTable,
    settings: () => ({}),
    argv: (fixtures) => [fixtures.prArtifact],
    run: async (run) => {
      const lines = await activityShown(run, "2 of 4 checks failing");
      run.observe("identityLines", lines);
      const checks = rowStarting(lines, "2 of 4 checks failing");
      run.check(
        "the checks item reads 2 of 4 checks failing, linked to the Checks tab, with the failing names left to its tooltip",
        checks?.text === "2 of 4 checks failing" &&
          JSON.stringify(checks.links) ===
            JSON.stringify([{ text: "2 of 4 checks failing", href: `${PR_URL}/checks` }]),
        checks ?? lines?.rows,
      );
      checkActivityRows(run, lines);
      await run.shot("activity");

      await run.page.locator(IDENTITY).getByRole("button", { name: "mira's description" }).click();
      const opened = await until(async () => {
        const now = await identityLines(run.page);
        return now?.fold?.body === null || now?.fold?.body === undefined ? null : now.fold;
      });
      run.observe("descriptionOpened", opened);
      run.check(
        "opened, the description draws its heading Why and its link",
        opened?.expanded === "true" &&
          opened.body.headings.some((heading) => heading.text === "Why") &&
          opened.body.links.some(
            (link) => link.text === DESCRIPTION_LINK.text && link.href === DESCRIPTION_LINK.href,
          ),
        opened,
      );
      run.check(
        "the image is drawn as its alt text linked to its address, and no <img> is drawn",
        opened?.body.images === 0 &&
          opened.body.links.some(
            (link) => link.text === DESCRIPTION_IMAGE.alt && link.href === DESCRIPTION_IMAGE.src,
          ),
        opened?.body ?? null,
      );
      run.check(
        "the template's HTML comment is not drawn, as text or as markup",
        opened !== null &&
          !opened.body.text.includes(DESCRIPTION_COMMENT) &&
          !opened.body.text.includes("<!--") &&
          !opened.body.html.includes(DESCRIPTION_COMMENT),
        opened?.body.text ?? null,
      );
      await run.shot("description-open");

      const expected = {
        [`${PR.owner}/${PR.repo} #${PR.number}`]: PR_URL,
        "2 of 4 checks failing": `${PR_URL}/checks`,
        "1 open conversation": PR_URL,
      };
      const clicked = await openFromIdentity(run, Object.keys(expected));
      run.observe("openedFromLinks", clicked);
      run.check(
        "the name, checks and conversations links ask the OS to open exactly their https://github.com pages",
        JSON.stringify(clicked) === JSON.stringify(expected) &&
          Object.values(clicked).every((url) => typeof url === "string" && onGitHub(url)),
        clicked,
      );
      checkActivityQueries(run, 1);

      await run.relaunch({ argv: [run.fixtures.prArtifact], settings: { theme: DARK_THEME } });
      const theme = await run.page.evaluate(() => document.documentElement.dataset.theme ?? null);
      run.observe("themeAfterRelaunch", theme);
      run.check(`started again, the window draws ${DARK_THEME}`, theme === DARK_THEME, theme);
      const darkLines = await activityShown(run, "2 of 4 checks failing");
      run.check(
        "in the dark theme, the Summary draws the activity lines",
        darkLines !== null,
        darkLines?.rows ?? null,
      );
      await run.shot("dark-overview");
      await clickMenu(run.app, ["Reviewer", "Settings…"]);
      await run.page.getByRole("tab", { name: "GitHub" }).click();
      const darkSentence = await connectionSentence(run);
      run.observe("darkSettingsSentence", darkSentence);
      run.check(
        `in the dark theme, Settings ▸ GitHub says ${CONNECTED}`,
        darkSentence === CONNECTED,
        darkSentence,
      );
      await run.shot("dark-settings-github");
    },
  },
  "pr-activity-withheld": {
    standIn: withheldTable,
    settings: () => ({}),
    argv: (fixtures) => [fixtures.prArtifact],
    run: async (run) => {
      const table = withheldTable(run.fixtures);
      const exit = standInExit(
        table,
        [
          "api",
          "--hostname",
          "github.com",
          "--method",
          "POST",
          "--include",
          "--input",
          "-",
          "graphql",
        ],
        JSON.stringify({
          query: ACTIVITY_DOCUMENT,
          variables: { owner: PR.owner, repo: PR.repo, number: PR.number },
        }),
      );
      run.observe("standInExitForThisAnswer", exit);
      run.check(
        "the stand-in exits 1 for this answer, as gh api does for a GraphQL answer holding errors",
        exit === 1,
        exit,
      );

      const lines = await activityShown(run, "kim requested changes");
      run.observe("identityLines", lines);
      run.observe(
        "whatTheWindowDraws",
        lines === null
          ? "no activity line at all: the whole block is gone"
          : lines.rows.map((row) => row.text),
      );
      const checksRow = lines?.rows.find((row) => /\bchecks?\b/u.test(row.text)) ?? null;
      run.check(
        "with the checks withheld, no checks item is drawn, and nothing says they failed to load",
        lines !== null && checksRow === null && !/could not|couldn't|failed/iu.test(lines.text),
        checksRow ?? lines?.text ?? null,
      );
      checkActivityRows(run, lines);
      await run.shot("activity");
      checkActivityQueries(run, 1);
    },
  },
  "focus-refresh": {
    standIn: failingTable,
    settings: () => ({}),
    argv: (fixtures) => [fixtures.prArtifact],
    run: async (run) => {
      const { head, base } = run.fixtures.repo;
      run.observe("focusRefreshMs", FOCUS_REFRESH_MS);
      const first = await activityShown(run, "2 of 4 checks failing");
      run.observe("linesBefore", first?.rows.map((row) => row.text) ?? null);
      run.check("the overview first shows 2 of 4 checks failing", first !== null, first);
      const atLaunch = askedSoFar(run);
      run.observe("askedAtLaunch", atLaunch);
      run.check(
        "at launch gh was asked once for the pull request and once for its activity",
        atLaunch.pullRequestReads === 1 && atLaunch.activityQueries === 1,
        atLaunch,
      );
      await run.shot("before");

      const movedOn = activityTable({
        head: PUSHED_HEAD,
        base,
        activity: graphqlAnswer(
          activityData({
            head: PUSHED_HEAD,
            reviewedHead: head,
            statusCheckRollup: rollup("SUCCESS", PASSING_RUNS),
          }),
        ),
        extra: {
          [compareEndpoint(head, PUSHED_HEAD)]: [
            SERVER_ERROR,
            jsonAnswer({ status: "ahead", ahead_by: 1, behind_by: 0, commits: [], files: [] }),
          ],
        },
      });
      run.standIn.setTable(movedOn);

      const inside = await leaveAndReturn(run);
      await run.page.waitForTimeout(QUIET_MS);
      const afterInside = askedSoFar(run);
      run.observe("focusInsideInterval", { ...inside, asked: afterInside });
      run.check(
        "a focus inside the interval asks gh nothing",
        JSON.stringify(afterInside) === JSON.stringify(atLaunch),
        afterInside,
      );

      const offsetMs = FOCUS_REFRESH_MS + 60_000;
      await run.page.clock.setSystemTime(new Date(Date.now() + offsetMs));
      const pageAhead = (await run.page.evaluate(() => Date.now())) - Date.now();
      const timersRun = await Promise.race([
        run.page.evaluate(
          () =>
            new Promise((done) => {
              setTimeout(() => done(true), 50);
            }),
        ),
        new Promise((done) => {
          setTimeout(() => done(false), 3000);
        }),
      ]);
      run.observe("clock", {
        method: "page.clock.setSystemTime: the window's Date moved, nothing waited for",
        offsetMs,
        pageAheadByMs: pageAhead,
        pageTimersStillRun: timersRun,
      });
      run.check(
        "the page's clock reads past the interval, and its timers still run",
        pageAhead >= FOCUS_REFRESH_MS && timersRun === true,
        { pageAhead, timersRun },
      );
      const past = await leaveAndReturn(run);
      const afterPast = await until(() => {
        const asked = askedSoFar(run);
        return asked.pullRequestReads > atLaunch.pullRequestReads &&
          asked.activityQueries > atLaunch.activityQueries
          ? asked
          : null;
      });
      await run.page.waitForTimeout(1000);
      const settled = askedSoFar(run);
      run.observe("focusPastInterval", { ...past, asked: settled });
      run.check(
        "a focus past the interval asks gh for the pull request once more and its activity once more",
        afterPast !== null &&
          settled.pullRequestReads === atLaunch.pullRequestReads + 1 &&
          settled.activityQueries === atLaunch.activityQueries + 1,
        settled,
      );
      checkActivityQueries(run, 2);
      const changed = await activityShown(run, "4 checks passing");
      const atNewHead = `GitHub has the pull request at ${PUSHED_HEAD.slice(0, 7)}, not at the commit this review read.`;
      const unanswered = await movedLine(run, (text) => text.includes(atNewHead));
      run.observe("linesAfter", changed?.rows.map((row) => row.text) ?? null);
      run.observe("movedLineWhileCompareFailed", unanswered);
      run.check(
        "the block takes the new answers: 4 checks passing, and, with the compare of the new head failed, the callout says where GitHub has the pull request",
        rowStarting(changed, "4 checks passing")?.text === "4 checks passing" &&
          unanswered !== null &&
          compareReads(run, head, PUSHED_HEAD) === 1,
        {
          rows: changed?.rows ?? null,
          moved: unanswered,
          compares: compareReads(run, head, PUSHED_HEAD),
        },
      );
      await run.shot("compare-failed");

      await run.page.clock.setSystemTime(new Date(Date.now() + 2 * offsetMs));
      const again = await leaveAndReturn(run);
      const moved = await movedLine(run, (text) => text.includes("after this review"));
      await run.page.waitForTimeout(1000);
      const afterAgain = { ...askedSoFar(run), compareReads: compareReads(run, head, PUSHED_HEAD) };
      run.observe("focusPastIntervalAgain", { ...again, asked: afterAgain });
      run.observe("movedLineAfter", moved);
      run.check(
        "a focus past the interval asks the failed compare again with the pull request and its activity, and the callout says 1 commit was pushed after this review",
        afterAgain.pullRequestReads === atLaunch.pullRequestReads + 2 &&
          afterAgain.activityQueries === atLaunch.activityQueries + 2 &&
          afterAgain.compareReads === 2 &&
          moved?.includes("1 commit was pushed after this review.") === true,
        { asked: afterAgain, moved },
      );
      checkActivityQueries(run, 3);
      await run.shot("after");

      run.standIn.setTable({
        ...movedOn,
        auth: {
          hosts: {
            "github.com": [
              {
                state: "error",
                error: "The token in keyring is invalid.",
                active: true,
                host: "github.com",
                login: STAND_IN_LOGIN,
                tokenSource: "keyring",
                gitProtocol: "https",
              },
            ],
          },
        },
        api: Object.fromEntries(Object.keys(movedOn.api).map((key) => [key, [BAD_CREDENTIALS]])),
      });
      await run.page.clock.setSystemTime(new Date(Date.now() + 3 * offsetMs));
      const signOut = await leaveAndReturn(run);
      const quiet = await until(async () => {
        const lines = await identityLines(run.page);
        return lines !== null && rowStarting(lines, "kim requested changes") === undefined
          ? lines
          : null;
      }, 20_000);
      const off = await run.page.evaluate(() => window.reviewer.getGitHubStatus());
      run.observe("githubStatusAfterSignOut", off);
      run.observe("linesSignedOut", quiet?.rows.map((row) => row.text) ?? null);
      run.check(
        "after gh's sign-in goes and a focus past the interval meets the refusal, the window takes the reader as signed out: the status strip is gone",
        off.kind === "signedOut" && quiet !== null,
        { off, rows: quiet?.rows ?? null },
      );
      await run.page.waitForTimeout(QUIET_MS);
      const beforeAnonymous = askedSoFar(run);
      await run.page.clock.setSystemTime(new Date(Date.now() + 4 * offsetMs));
      const anonymous = await leaveAndReturn(run);
      await run.page.waitForTimeout(QUIET_MS);
      const afterAnonymous = askedSoFar(run);
      run.observe("focusSignedOut", { ...anonymous, asked: afterAnonymous });
      run.check(
        "signed out, a focus past the interval asks GitHub nothing about the pull request",
        JSON.stringify(afterAnonymous) === JSON.stringify(beforeAnonymous),
        { beforeAnonymous, afterAnonymous },
      );
      await run.shot("signed-out");
      const focuses = [inside, past, again, signOut, anonymous];
      run.check(
        "(the driver's condition, not the app's) every focus above was the system's own, not a dispatched event",
        focuses.every((focus) => focus.how.startsWith("a second window")),
        focuses,
      );
    },
  },
  "refresh-press": {
    standIn: (fixtures) => refreshTable(fixtures, { checks: "FAILURE", reviewState: "PENDING" }),
    settings: () => ({}),
    argv: (fixtures) => [postingFixture(fixtures).artifact],
    run: async (run) => {
      const { page } = run;
      const failing = await activityShown(run, "2 of 4 checks failing");
      run.check("the Summary first shows 2 of 4 checks failing", failing !== null, failing);
      await summaryEntry(page).click();
      const primary = page.getByRole("dialog").getByRole("button", { name: "Post 3 as drafts" });
      await primary.waitFor({ timeout: 20_000 });
      await primary.click();
      const marked = await countPendingMarks(page, 3);
      await page.keyboard.press("Escape");
      const pendingBefore = await until(async () => {
        const rows = await pendingRows(page);
        return rows.some((row) => row.startsWith("3 drafts pending on GitHub")) ? rows : null;
      }, 20_000);
      run.check(
        "posted, three comments read Pending on GitHub and the block says 3 drafts are pending",
        marked !== null && pendingBefore !== null,
        { marked, pendingBefore },
      );
      const before = { ...askedSoFar(run), postedReads: postedReviewReads(run) };
      run.observe("askedBeforeRefresh", before);
      await run.shot("before-refresh");

      run.standIn.setTable(
        refreshTable(run.fixtures, { checks: "SUCCESS", reviewState: "SUBMITTED" }),
      );
      const button = page.locator(IDENTITY).getByRole("button", { name: "Refresh from GitHub" });
      await button.click();
      const passing = await activityShown(run, "4 checks passing");
      const pendingAfter = await until(async () => {
        const rows = await pendingRows(page);
        return rows.length === 0 ? rows : null;
      }, 20_000);
      const after = { ...askedSoFar(run), postedReads: postedReviewReads(run) };
      run.observe("askedAfterRefresh", after);
      run.check(
        "Refresh asks gh again for the pull request, its activity and where the drafts stand, and the block takes the answers: 4 checks passing and no pending line",
        passing !== null &&
          pendingAfter !== null &&
          after.pullRequestReads > before.pullRequestReads &&
          after.activityQueries === before.activityQueries + 1 &&
          after.postedReads === before.postedReads + 1,
        { before, after, rows: passing?.rows ?? null, pendingAfter },
      );
      await run.shot("after-refresh");

      run.standIn.setTable({
        ...refreshTable(run.fixtures, { checks: "SUCCESS", reviewState: "SUBMITTED" }),
        api: {
          ...refreshTable(run.fixtures, { checks: "SUCCESS", reviewState: "SUBMITTED" }).api,
          [PR_ENDPOINT]: [SERVER_ERROR],
        },
      });
      await focusWindow(run);
      const clicked = await clickMenu(run.app, ["View", "Refresh from GitHub"]);
      run.check(
        "View ▸ Refresh from GitHub is enabled on a review of a pull request",
        clicked,
        clicked,
      );
      const failed = await until(async () => {
        const text = await page.locator(IDENTITY).innerText();
        return text.includes(REFRESH_FAILED) ? text : null;
      }, 20_000);
      const byMenu = { ...askedSoFar(run), postedReads: postedReviewReads(run) };
      run.observe("askedAfterMenu", byMenu);
      run.check(
        `View ▸ Refresh from GitHub asks again, and GitHub's trouble leaves one line, "${REFRESH_FAILED}", with 4 checks passing still drawn`,
        failed !== null &&
          byMenu.pullRequestReads > after.pullRequestReads &&
          byMenu.activityQueries === after.activityQueries + 1 &&
          (await activityShown(run, "4 checks passing")) !== null,
        { byMenu, failed },
      );
      await run.shot("refresh-failed");
    },
  },
};
