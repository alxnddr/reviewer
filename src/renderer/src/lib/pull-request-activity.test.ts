import { describe, expect, it } from "vitest";
import {
  PULL_REQUEST_BODY_MAX,
  type GitHubChecks,
  type GitHubReview,
  type GitHubReviewThread,
} from "../../../shared/github-ipc";
import { githubPullRequestOf } from "../../../shared/pull-request";
import type { Comment } from "../../../shared/review";
import { githubStatus, pullRequestActivity } from "../stores/__fixtures__/github";
import {
  activityView,
  checksLine,
  closingIssues,
  conversationsLine,
  descriptionCutShort,
  descriptionLabel,
  descriptionMarkdown,
  nameList,
  overlappingThreads,
  overlapShown,
  readerLogin,
  reviewersLine,
  waitingRows,
} from "./pull-request-activity";

// What the overview says about what is happening on a pull request, line by line: each sentence
// in each state, and nothing at all where GitHub said nothing.

const PR = githubPullRequestOf({ owner: "acme", repo: "widget" }, 482);
const HEAD = "a".repeat(40);
const REVIEWED = "b".repeat(40);
const CHECKS_PAGE = "https://github.com/acme/widget/pull/482/checks";

function checks(overrides: Partial<GitHubChecks>): GitHubChecks {
  return {
    state: "passing",
    counts: { passing: 0, failing: 0, running: 0, skipped: 0 },
    checks: [],
    ...overrides,
  };
}

function review(login: string | null, state: GitHubReview["state"], bot = false): GitHubReview {
  return { login, bot, state, at: "2026-12-06T10:15:00Z" };
}

function thread(overrides: Partial<GitHubReviewThread> = {}): GitHubReviewThread {
  return {
    path: "src/queue.ts",
    side: "RIGHT",
    resolved: false,
    outdated: false,
    lines: { start: 42, end: 42 },
    original: { commit: REVIEWED, lines: { start: 40, end: 41 } },
    author: "lee",
    bot: false,
    url: "https://github.com/acme/widget/pull/482#discussion_r1",
    ...overrides,
  };
}

function comment(file: string, startLine: number, endLine: number): Comment {
  return { id: `${file}:${startLine}`, file, side: "additions", startLine, endLine, body: "why" };
}

describe("activityView", () => {
  it("draws nothing without a sign-in, whatever the store holds", () => {
    expect(
      activityView({ phase: "loaded", value: pullRequestActivity(), fetchedAt: 1 }, false),
    ).toEqual({ kind: "nothing" });
  });

  it("holds the rows open until GitHub answers, then shows the answer", () => {
    expect(activityView(null, true)).toEqual({ kind: "waiting" });
    expect(activityView({ phase: "idle" }, true)).toEqual({ kind: "waiting" });
    expect(activityView({ phase: "loading" }, true)).toEqual({ kind: "waiting" });
    expect(
      activityView({ phase: "loaded", value: pullRequestActivity(), fetchedAt: 1 }, true),
    ).toEqual({ kind: "shown", activity: pullRequestActivity() });
  });

  it("draws nothing for a failure rather than an error", () => {
    expect(activityView({ phase: "failed", failure: { code: "noToken" } }, true)).toEqual({
      kind: "nothing",
    });
    expect(activityView({ phase: "failed", failure: { code: "forbidden" } }, true)).toEqual({
      kind: "nothing",
    });
  });
});

describe("readerLogin", () => {
  it("names whoever main asks as, in its order", () => {
    const token = {
      kind: "fineGrained" as const,
      login: "sam-work",
      owner: "acme",
      expiresAt: null,
    };
    const classic = {
      kind: "classic" as const,
      login: "sam-classic",
      owner: null,
      expiresAt: null,
    };
    const gh = { kind: "ready" as const, login: "sam" };
    expect(readerLogin(githubStatus({ tokens: [token], gh }), "Acme")).toBe("sam-work");
    expect(readerLogin(githubStatus({ tokens: [token], gh }), "other")).toBe("sam");
    expect(readerLogin(githubStatus({ tokens: [classic] }), "other")).toBe("sam-classic");
    expect(readerLogin(githubStatus(), "acme")).toBeNull();
    expect(readerLogin(null, "acme")).toBeNull();
  });
});

describe("nameList", () => {
  it("names three, then counts the rest", () => {
    expect(nameList(["a"])).toBe("a");
    expect(nameList(["a", "b"])).toBe("a and b");
    expect(nameList(["a", "b", "c"])).toBe("a, b and c");
    expect(nameList(["a", "b", "c", "d", "e"])).toBe("a, b, c and 2 more");
  });
});

describe("checksLine", () => {
  it("says passing with the count, and the skipped ones apart", () => {
    expect(
      checksLine(
        checks({ counts: { passing: 12, failing: 0, running: 0, skipped: 0 } }),
        PR,
        HEAD,
        HEAD,
      ),
    ).toEqual({
      tone: "passing",
      summary: "12 checks passing",
      failing: [],
      moreFailing: 0,
      newer: false,
    });
    expect(
      checksLine(
        checks({ counts: { passing: 1, failing: 0, running: 0, skipped: 2 } }),
        PR,
        HEAD,
        null,
      ).summary,
    ).toBe("1 check passing, 2 skipped");
  });

  it("says skipped, not zero passing, when GitHub rolls up only skipped checks as passing", () => {
    const summary = (passing: number, skipped: number): string =>
      checksLine(checks({ counts: { passing, failing: 0, running: 0, skipped } }), PR, HEAD, HEAD)
        .summary;
    expect(summary(0, 2)).toBe("2 checks skipped");
    expect(summary(0, 1)).toBe("1 check skipped");
    expect(summary(0, 0)).toBe("Checks passing");
  });

  it("counts failing checks without 'of' when every check failed, in the singular for one", () => {
    const summary = (failing: number, passing: number): string =>
      checksLine(
        checks({ state: "failing", counts: { passing, failing, running: 0, skipped: 0 } }),
        PR,
        HEAD,
        HEAD,
      ).summary;
    expect(summary(1, 0)).toBe("1 check failing");
    expect(summary(3, 0)).toBe("3 checks failing");
    expect(summary(1, 1)).toBe("1 of 2 checks failing");
  });

  it("names the first failing checks, linking a status with no page to the Checks tab", () => {
    const failing = checks({
      state: "failing",
      counts: { passing: 9, failing: 5, running: 0, skipped: 0 },
      checks: [
        { name: "build", outcome: "passing", url: "https://github.com/acme/widget/runs/1" },
        { name: "e2e", outcome: "failing", url: "https://github.com/acme/widget/runs/2" },
        { name: "ci/legacy", outcome: "failing", url: null },
        { name: "lint", outcome: "failing", url: "https://github.com/acme/widget/runs/3" },
        { name: "types", outcome: "failing", url: "https://github.com/acme/widget/runs/4" },
      ],
    });
    expect(checksLine(failing, PR, HEAD, HEAD)).toEqual({
      tone: "failing",
      summary: "5 of 14 checks failing",
      failing: [
        { name: "e2e", url: "https://github.com/acme/widget/runs/2" },
        { name: "ci/legacy", url: CHECKS_PAGE },
        { name: "lint", url: "https://github.com/acme/widget/runs/3" },
      ],
      moreFailing: 2,
      newer: false,
    });
  });

  it("says how many are done while checks run, and no checks when there are none", () => {
    expect(
      checksLine(
        checks({ state: "running", counts: { passing: 6, failing: 0, running: 3, skipped: 1 } }),
        PR,
        HEAD,
        HEAD,
      ).summary,
    ).toBe("Checks running, 7 of 10 done");
    expect(checksLine(checks({ state: "none" }), PR, HEAD, HEAD).summary).toBe("No checks");
  });

  it("says the checks are for a newer commit only when both commits are known and differ", () => {
    expect(checksLine(checks({}), PR, HEAD, REVIEWED).newer).toBe(true);
    expect(checksLine(checks({}), PR, HEAD, HEAD).newer).toBe(false);
    expect(checksLine(checks({}), PR, null, REVIEWED).newer).toBe(false);
    expect(checksLine(checks({}), PR, HEAD, null).newer).toBe(false);
  });
});

describe("reviewersLine", () => {
  it("groups reviewers by how they reviewed, changes requested first, and names who is still asked", () => {
    expect(
      reviewersLine(
        [
          review("lee", "approved"),
          review("kim", "changesRequested"),
          review("coderabbitai", "commented", true),
          review(null, "commented"),
        ],
        [
          { kind: "user", name: "Sam" },
          { kind: "team", name: "platform" },
          { kind: "bot", name: "copilot" },
        ],
        "sam",
      ),
    ).toBe(
      "Changes requested by kim · Approved by lee · Comments from coderabbitai (bot) and ghost · Waiting on you, platform (team) and copilot (bot)",
    );
  });

  it("says nobody has reviewed yet, and who is asked", () => {
    expect(reviewersLine([], [], null)).toBe("No reviews yet");
    expect(reviewersLine([], [{ kind: "user", name: "lee" }], "sam")).toBe(
      "No reviews yet · Waiting on lee",
    );
    expect(reviewersLine([review("sam", "approved")], [], "SAM")).toBe("Approved by you");
  });

  it("says what GitHub said when one half was withheld, and nothing when both were", () => {
    expect(reviewersLine(null, [{ kind: "user", name: "lee" }], null)).toBe("Waiting on lee");
    expect(reviewersLine(null, [], null)).toBeNull();
    expect(reviewersLine([review("lee", "approved")], null, null)).toBe("Approved by lee");
    expect(reviewersLine(null, null, null)).toBeNull();
  });
});

describe("conversationsLine", () => {
  it("counts the unresolved ones against all of them", () => {
    expect(
      conversationsLine([thread(), thread({ resolved: true }), thread({ resolved: true })], 3),
    ).toBe("1 of 3 conversations unresolved");
    expect(conversationsLine([thread({ resolved: true }), thread({ resolved: true })], 2)).toBe(
      "All 2 conversations resolved",
    );
    expect(conversationsLine([thread({ resolved: true })], 1)).toBe("1 conversation, resolved");
    expect(conversationsLine([thread()], 1)).toBe("1 of 1 conversation unresolved");
  });

  it("says at least when GitHub has more threads than it named", () => {
    expect(conversationsLine([thread(), thread({ resolved: true })], 250)).toBe(
      "At least 1 of 250 conversations unresolved",
    );
    expect(conversationsLine([thread({ resolved: true })], 250)).toBe(
      "No unresolved conversation among the first 1 of 250",
    );
  });

  it("says nothing with no conversations, or none GitHub named", () => {
    expect(conversationsLine([], 0)).toBeNull();
    expect(conversationsLine(null, null)).toBeNull();
  });
});

describe("overlappingThreads", () => {
  const base = { head: HEAD, reviewedHead: REVIEWED, me: null };

  it("finds an open thread written on the reviewed commit over a commented line", () => {
    expect(
      overlappingThreads({
        ...base,
        threads: [thread()],
        comments: [comment("src/queue.ts", 41, 45)],
      }),
    ).toEqual([
      {
        label: "src/queue.ts:40-41",
        author: "lee",
        url: "https://github.com/acme/widget/pull/482#discussion_r1",
      },
    ]);
  });

  it("reads a thread's current lines when GitHub's head is the reviewed commit", () => {
    const atHead = { ...base, head: REVIEWED };
    const found = overlappingThreads({
      ...atHead,
      threads: [thread({ original: null })],
      comments: [comment("src/queue.ts", 42, 42)],
    });
    expect(found.map((overlap) => overlap.label)).toEqual(["src/queue.ts:42"]);
  });

  it("compares nothing it cannot place at the reviewed commit", () => {
    const elsewhere = thread({ original: { commit: HEAD, lines: { start: 40, end: 41 } } });
    expect(
      overlappingThreads({
        ...base,
        threads: [elsewhere],
        comments: [comment("src/queue.ts", 40, 41)],
      }),
    ).toEqual([]);
    expect(
      overlappingThreads({
        ...base,
        reviewedHead: null,
        threads: [thread()],
        comments: [comment("src/queue.ts", 40, 41)],
      }),
    ).toEqual([]);
  });

  it("leaves out resolved and outdated threads, other files, other sides and other lines", () => {
    const comments = [comment("src/queue.ts", 40, 40)];
    for (const other of [
      thread({ resolved: true }),
      thread({ outdated: true }),
      thread({ path: "src/api.ts" }),
      thread({ side: "LEFT" }),
      thread({ original: { commit: REVIEWED, lines: { start: 50, end: 52 } } }),
    ]) {
      expect(overlappingThreads({ ...base, threads: [other], comments })).toEqual([]);
    }
  });

  it("names a deleted account, an app and the reader the way the reviewers line does", () => {
    const comments = [comment("src/queue.ts", 40, 40)];
    const authors = [
      thread({ author: null }),
      thread({ author: "coderabbitai", bot: true }),
      thread({ author: "Sam" }),
    ].flatMap((one) => overlappingThreads({ ...base, me: "sam", threads: [one], comments }));
    expect(authors.map((overlap) => overlap.author)).toEqual([
      "ghost",
      "coderabbitai (bot)",
      "you",
    ]);
  });

  it("shows three and counts the rest", () => {
    const five = Array.from({ length: 5 }, (_, index) => ({
      label: `a.ts:${index + 1}`,
      author: "lee",
      url: null,
    }));
    expect(overlapShown(five)).toEqual({ shown: five.slice(0, 3), more: 2 });
  });
});

describe("closingIssues", () => {
  it("labels an issue here by number and one elsewhere by its repository", () => {
    expect(
      closingIssues([
        {
          number: 470,
          title: "Uploads fail",
          url: "https://github.com/acme/widget/issues/470",
          repository: null,
        },
        {
          number: 12,
          title: "Write the guide",
          url: "https://github.com/acme/handbook/issues/12",
          repository: { owner: "acme", repo: "handbook" },
        },
      ]),
    ).toEqual([
      { label: "#470", title: "Uploads fail", url: "https://github.com/acme/widget/issues/470" },
      {
        label: "acme/handbook#12",
        title: "Write the guide",
        url: "https://github.com/acme/handbook/issues/12",
      },
    ]);
  });
});

describe("the description", () => {
  it("drops a template's HTML comments, and keeps one quoted as code", () => {
    const body = [
      "<!-- Describe your change -->",
      "## Summary",
      "",
      "Retries uploads. <!-- inline note -->",
      "",
      "`<!-- kept -->`",
      "",
      "```html",
      "<!-- kept too -->",
      "```",
      "<!--",
      "multi-line",
      "-->",
    ].join("\n");
    expect(descriptionMarkdown(body)).toBe(
      [
        "## Summary",
        "",
        "Retries uploads. ",
        "",
        "`<!-- kept -->`",
        "",
        "```html",
        "<!-- kept too -->",
        "```",
      ].join("\n"),
    );
  });

  it("is empty when only comments were there", () => {
    expect(descriptionMarkdown("<!-- nothing written -->\n\n")).toBe("");
  });

  it("knows a description main cut short", () => {
    expect(descriptionCutShort("x".repeat(PULL_REQUEST_BODY_MAX))).toBe(true);
    expect(descriptionCutShort("x".repeat(PULL_REQUEST_BODY_MAX - 1))).toBe(false);
  });

  it("names whose description it is when GitHub said", () => {
    expect(descriptionLabel("sam")).toBe("Description from sam");
    expect(descriptionLabel(null)).toBe("Description");
  });
});

describe("waitingRows", () => {
  it("holds the checks and reviews rows, and the description's until the description is known", () => {
    expect(waitingRows(false)).toBe(3);
    expect(waitingRows(true)).toBe(2);
  });
});
