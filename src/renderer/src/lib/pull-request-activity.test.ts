import { describe, expect, it } from "vitest";
import {
  PULL_REQUEST_BODY_MAX,
  type GitHubChecks,
  type GitHubReview,
  type GitHubReviewThread,
} from "../../../shared/github-ipc";
import type { Comment } from "../../../shared/review";
import { pullRequestActivity, pullRequestInfo } from "../stores/__fixtures__/github";
import {
  activityView,
  checksItem,
  descriptionLabel,
  descriptionMarkdown,
  descriptionView,
  nameList,
  openConversations,
  overlappingThreads,
  reviewerFaces,
  reviewersItem,
  stackItem,
} from "./pull-request-activity";
import { githubPullRequestOf } from "../../../shared/pull-request";

// What the overview says about what is happening on a pull request, item by item: each string in
// each state, and nothing at all where GitHub said nothing.

const HEAD = "a".repeat(40);
const REVIEWED = "b".repeat(40);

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

describe("stackItem", () => {
  const pr = githubPullRequestOf({ owner: "acme", repo: "widget" }, 482);

  it("says the layer and the stack, and lists every layer, bottom first", () => {
    const item = stackItem(
      {
        size: 3,
        trunk: "main",
        position: 2,
        layers: [
          { position: 1, number: 481, title: "Bottom", state: "merged" },
          { position: 2, number: 482, title: "Middle", state: "open" },
          { position: 3, number: 483, title: "Top", state: "open" },
        ],
      },
      pr,
    );
    expect(item?.text).toBe("Layer 2 of 3");
    expect(item?.tooltip).toBe("A stack of 3 pull requests into main. Layer 1 merges first.");
    expect(item?.layers).toEqual([
      { position: 1, number: 481, title: "Bottom", current: false, state: "Merged" },
      { position: 2, number: 482, title: "Middle", current: true, state: null },
      { position: 3, number: 483, title: "Top", current: false, state: null },
    ]);
  });

  it("is nothing outside a stack", () => {
    expect(stackItem(null, pr)).toBeNull();
    expect(stackItem(undefined, pr)).toBeNull();
  });
});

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

describe("nameList", () => {
  it("names three, then counts the rest", () => {
    expect(nameList(["a"])).toBe("a");
    expect(nameList(["a", "b"])).toBe("a and b");
    expect(nameList(["a", "b", "c"])).toBe("a, b and c");
    expect(nameList(["a", "b", "c", "d", "e"])).toBe("a, b, c and 2 more");
  });

  it("counts names the list does not hold into the same more", () => {
    expect(nameList(["a", "b", "c", "d"], 2)).toBe("a, b, c and 3 more");
    expect(nameList(["a"], 1)).toBe("a and 1 more");
  });
});

describe("checksItem", () => {
  it("says passing with the count, and the skipped ones apart", () => {
    expect(
      checksItem(
        checks({ counts: { passing: 12, failing: 0, running: 0, skipped: 0 } }),
        HEAD,
        HEAD,
      ),
    ).toEqual({ tone: "passing", text: "12 checks passing", tooltip: null });
    expect(
      checksItem(checks({ counts: { passing: 1, failing: 0, running: 0, skipped: 2 } }), HEAD, null)
        ?.text,
    ).toBe("1 check passing, 2 skipped");
  });

  it("says skipped, not zero passing, when GitHub rolls up only skipped checks as passing", () => {
    const text = (passing: number, skipped: number): string | undefined =>
      checksItem(checks({ counts: { passing, failing: 0, running: 0, skipped } }), HEAD, HEAD)
        ?.text;
    expect(text(0, 2)).toBe("2 checks skipped");
    expect(text(0, 1)).toBe("1 check skipped");
    expect(text(0, 0)).toBe("Checks passing");
  });

  it("counts failing checks without 'of' when every check failed, in the singular for one", () => {
    const text = (failing: number, passing: number): string | undefined =>
      checksItem(
        checks({ state: "failing", counts: { passing, failing, running: 0, skipped: 0 } }),
        HEAD,
        HEAD,
      )?.text;
    expect(text(1, 0)).toBe("1 check failing");
    expect(text(3, 0)).toBe("3 checks failing");
    expect(text(1, 1)).toBe("1 of 2 checks failing");
    expect(text(0, 2)).toBe("Checks failing");
  });

  it("names the failing checks in the tooltip, not in the strip, and counts the rest", () => {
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
    expect(checksItem(failing, HEAD, HEAD)).toEqual({
      tone: "failing",
      text: "5 of 14 checks failing",
      tooltip: "Failing: e2e, ci/legacy, lint and 2 more.",
    });
  });

  it("says how many are done while checks run, and nothing when there are none", () => {
    expect(
      checksItem(
        checks({ state: "running", counts: { passing: 6, failing: 0, running: 3, skipped: 1 } }),
        HEAD,
        HEAD,
      ),
    ).toEqual({ tone: "running", text: "Checks running, 7 of 10 done", tooltip: null });
    expect(checksItem(checks({ state: "none" }), HEAD, HEAD)).toBeNull();
  });

  it("says the checks ran on a newer commit only when both commits are known and differ", () => {
    const newer = "They ran on the newest commit, not the one this review read.";
    expect(checksItem(checks({}), HEAD, REVIEWED)?.tooltip).toBe(newer);
    expect(checksItem(checks({}), HEAD, HEAD)?.tooltip).toBeNull();
    expect(checksItem(checks({}), null, REVIEWED)?.tooltip).toBeNull();
    expect(checksItem(checks({}), HEAD, null)?.tooltip).toBeNull();
    expect(
      checksItem(
        checks({
          state: "failing",
          counts: { passing: 0, failing: 1, running: 0, skipped: 0 },
          checks: [{ name: "e2e", outcome: "failing", url: null }],
        }),
        HEAD,
        REVIEWED,
      )?.tooltip,
    ).toBe(`Failing: e2e. ${newer}`);
  });
});

describe("reviewerFaces", () => {
  it("orders the faces by where each reviewer stands, and does not show a reviewer twice", () => {
    const faces = reviewerFaces(
      [
        { ...review("lee", "approved"), avatar: "https://avatars.githubusercontent.com/u/1" },
        review("kim", "changesRequested"),
        review("coderabbitai", "commented", true),
      ],
      [
        { kind: "user", name: "Lee" },
        { kind: "user", name: "sam" },
        { kind: "team", name: "platform" },
      ],
      "sam",
    );
    expect(faces.map((face) => [face.name, face.stand, face.avatar])).toEqual([
      ["kim", "changesRequested", null],
      ["lee", "approved", "https://avatars.githubusercontent.com/u/1"],
      ["coderabbitai (bot)", "commented", null],
      ["you", "waiting", null],
      ["platform (team)", "waiting", null],
    ]);
  });
});

describe("reviewersItem", () => {
  it("says the verdicts, changes requested first, with comments and who is asked in the tooltip", () => {
    expect(
      reviewersItem(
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
    ).toEqual({
      text: "kim requested changes, lee approved",
      tooltip:
        "coderabbitai (bot) and ghost commented. Waiting on you, platform (team) and copilot (bot).",
    });
  });

  it("leads with the comments only when nobody gave a verdict", () => {
    expect(reviewersItem([review("coderabbitai", "commented", true)], [], null)).toEqual({
      text: "coderabbitai (bot) commented",
      tooltip: null,
    });
  });

  it("says nobody has reviewed yet, and calls the reader you", () => {
    expect(reviewersItem([], [], null)).toEqual({ text: "No reviews yet", tooltip: null });
    expect(reviewersItem([], [{ kind: "user", name: "lee" }], "sam")).toEqual({
      text: "No reviews yet",
      tooltip: "Waiting on lee.",
    });
    expect(reviewersItem([review("sam", "approved")], [], "SAM")).toEqual({
      text: "you approved",
      tooltip: null,
    });
  });

  it("says what GitHub said when one half was withheld, and nothing when both were", () => {
    expect(reviewersItem(null, [{ kind: "user", name: "lee" }], null)).toEqual({
      text: "Waiting on lee",
      tooltip: null,
    });
    expect(reviewersItem(null, [], null)).toBeNull();
    expect(reviewersItem([review("lee", "approved")], null, null)).toEqual({
      text: "lee approved",
      tooltip: null,
    });
    expect(reviewersItem(null, null, null)).toBeNull();
  });
});

describe("openConversations", () => {
  it("counts the open ones", () => {
    expect(
      openConversations([thread(), thread({ resolved: true }), thread({ resolved: true })], 3),
    ).toBe("1 open conversation");
    expect(openConversations([thread(), thread()], 2)).toBe("2 open conversations");
  });

  it("says at least when GitHub has more threads than it named", () => {
    expect(openConversations([thread(), thread({ resolved: true })], 250)).toBe(
      "At least 1 open conversation",
    );
  });

  it("says nothing when none is open, there are none, or GitHub named none", () => {
    expect(
      openConversations([thread({ resolved: true }), thread({ resolved: true })], 2),
    ).toBeNull();
    expect(openConversations([thread({ resolved: true })], 250)).toBeNull();
    expect(openConversations([], 0)).toBeNull();
    expect(openConversations(null, null)).toBeNull();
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

  it("names whose description it is when GitHub said", () => {
    expect(descriptionLabel("sam")).toBe("sam's description");
    expect(descriptionLabel(null)).toBe("Description");
  });
});

describe("descriptionView", () => {
  it("holds the fold's row until GitHub's account of the pull request is in", () => {
    expect(descriptionView(null, true)).toEqual({ kind: "waiting" });
    expect(descriptionView({ phase: "idle" }, true)).toEqual({ kind: "waiting" });
    expect(descriptionView({ phase: "loading" }, true)).toEqual({ kind: "waiting" });
  });

  it("draws nothing, and holds no row, for a reader who is not signed in", () => {
    expect(descriptionView(null, false)).toEqual({ kind: "none" });
    expect(
      descriptionView(
        { phase: "loaded", value: pullRequestInfo({ body: "Retries uploads." }), fetchedAt: 1 },
        false,
      ),
    ).toEqual({ kind: "none" });
  });

  it("draws nothing for a failure, an empty description or one that was only comments", () => {
    expect(descriptionView({ phase: "failed", failure: { code: "notFound" } }, true)).toEqual({
      kind: "none",
    });
    const loaded = (body: string) =>
      descriptionView({ phase: "loaded", value: pullRequestInfo({ body }), fetchedAt: 1 }, true);
    expect(loaded("")).toEqual({ kind: "none" });
    expect(loaded("<!-- nothing written -->\n")).toEqual({ kind: "none" });
  });

  it("shows the description with its author, and knows one main cut short", () => {
    const loaded = (body: string) =>
      descriptionView({ phase: "loaded", value: pullRequestInfo({ body }), fetchedAt: 1 }, true);
    expect(loaded("Retries uploads.")).toEqual({
      kind: "shown",
      text: "Retries uploads.",
      author: "mira",
      cutShort: false,
    });
    const long = "x".repeat(PULL_REQUEST_BODY_MAX);
    expect(loaded(long)).toEqual({ kind: "shown", text: long, author: "mira", cutShort: true });
    const under = "x".repeat(PULL_REQUEST_BODY_MAX - 1);
    expect(loaded(under)).toEqual({ kind: "shown", text: under, author: "mira", cutShort: false });
  });
});
