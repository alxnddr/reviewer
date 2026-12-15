import { describe, expect, it } from "vitest";
import type { GitHubQueue, GitHubQueueItem } from "../../shared/github-ipc";
import { githubPullRequestOf } from "../../shared/pull-request";
import { createGitHubClient, type GitHubAuth } from "./client";
import { createGitHubConnection } from "./connection";
import {
  fakeTransport,
  graphqlAnswer,
  jsonResponse,
  queueNode,
  queueNodes,
  queueSearch,
  SHA_ACTIVITY_EARLIER,
  SHA_ACTIVITY_HEAD,
  viewerReview,
} from "./fixtures";
import { createStandIn, ghOf, signedInAs } from "./gh-fixture";
import { GRAPHQL } from "./graphql-documents";
import {
  answerQueue,
  createQueueReader,
  getReviewQueue,
  QueueLogin,
  reviewQueueQuery,
  type QueueReader,
} from "./queue";

// The review queue: each standing a pull request can be in mapped to the wire, a row that is not
// one dropped on its own, errors read by type, no request with nobody to ask as, the memo, and
// the one request gh is handed for it. The answers are built from GitHub's published schema
// (`fixtures.ts` says so); no live answer was replayed.

const NOW = Date.UTC(2026, 11, 8);
const SAM = QueueLogin.parse("sam");
const GH: GitHubAuth = { kind: "gh", login: "sam" };

function answering(body: string) {
  const fake = fakeTransport(() => jsonResponse(body));
  return {
    fake,
    client: createGitHubClient({ transport: fake.transport, userAgent: "t" }),
  };
}

function read(body: string): ReturnType<typeof getReviewQueue> {
  return getReviewQueue(answering(body).client, GH, SAM, NOW);
}

/** A row of acme/widget as the fixtures' `queueNode` builds it, before its own differences. */
function row(number: number, overrides: Partial<GitHubQueueItem> = {}): GitHubQueueItem {
  return {
    pullRequest: githubPullRequestOf({ owner: "acme", repo: "widget" }, number),
    title: `Pull request ${number}`,
    author: "sam",
    draft: false,
    updatedAt: "2026-12-07T09:30:00Z",
    base: "main",
    head: SHA_ACTIVITY_HEAD,
    requested: true,
    mine: null,
    // `fixtures.ts`'s `queueNode` names an open request `RR_kwDO<number>`.
    ...(overrides.requested === false ? {} : { request: `RR_kwDO${number}` }),
    ...overrides,
  };
}

const FULL: GitHubQueue = {
  items: [
    row(501, { title: "Use websockets for the queue" }),
    row(491, {
      title: "Retry uploads with backoff",
      author: "lee",
      requested: false,
      mine: { state: "changesRequested", at: "2026-12-05T16:00:00Z", commit: SHA_ACTIVITY_EARLIER },
    }),
    row(490, {
      title: "Cache the token lookup",
      author: "kim",
      requested: false,
      mine: { state: "approved", at: "2026-12-05T16:00:00Z", commit: SHA_ACTIVITY_HEAD },
    }),
    row(488, {
      title: "Name the retry budget",
      mine: { state: "commented", at: "2026-12-05T16:00:00Z", commit: SHA_ACTIVITY_HEAD },
    }),
    // A pending review is a draft the author cannot see: not the reader's review yet.
    row(487, { title: "Drop the legacy poller" }),
    row(486, { title: "Sketch the offline mode", draft: true }),
    row(485, {
      title: "Bump the parser",
      author: null,
      requested: false,
      mine: { state: "dismissed", at: "2026-12-05T16:00:00Z", commit: SHA_ACTIVITY_EARLIER },
    }),
  ],
  // GitHub's count includes the issue, which is no row.
  total: 8,
};

describe("reviewQueueQuery", () => {
  it("searches the open pull requests the login is involved in as a reviewer, newest first", () => {
    expect(reviewQueueQuery(SAM)).toBe(
      "is:pr is:open archived:false review-involves:sam sort:updated-desc",
    );
  });

  it("takes only a login GitHub's alphabet allows, so no qualifier rides in on one", () => {
    expect(QueueLogin.safeParse("sam is:closed").success).toBe(false);
    expect(QueueLogin.safeParse("@me").success).toBe(false);
    expect(QueueLogin.safeParse("sam-lee_2").success).toBe(true);
  });
});

describe("getReviewQueue", () => {
  it("maps every standing a pull request can be in, and drops what is not a pull request", async () => {
    expect(await read(graphqlAnswer(queueSearch(queueNodes())))).toEqual({ ok: true, value: FULL });
  });

  it("sends the queue's document with the login's search and one page", async () => {
    const { fake, client } = answering(graphqlAnswer(queueSearch([])));
    await getReviewQueue(client, GH, SAM, NOW);
    expect(fake.calls).toHaveLength(1);
    expect(JSON.parse(String(fake.calls[0]?.init.body))).toEqual({
      query: GRAPHQL.REVIEW_QUEUE,
      variables: { q: reviewQueueQuery(SAM), first: 50 },
    });
  });

  it("drops a row that does not parse or does not agree with itself, and keeps the rest", async () => {
    const nodes = [
      null,
      queueNode(1, { headRefOid: "not a sha" }),
      queueNode(2, { url: "https://github.com/acme/widget/pull/3" }),
      queueNode(4, { repository: { nameWithOwner: "acme/other" } }),
      queueNode(5, { url: "https://example.com/acme/widget/pull/5" }),
      // A state GitHub adds later costs its row, never reads as "never reviewed".
      queueNode(6, { viewerLatestReview: viewerReview("SUPERSEDED", SHA_ACTIVITY_HEAD) }),
      queueNode(7, { repository: { nameWithOwner: "Acme/Widget" } }),
    ];
    const answer = await read(graphqlAnswer(queueSearch(nodes, 40)));
    expect(answer).toEqual({ ok: true, value: { items: [row(7)], total: 40 } });
  });

  it("keeps a field GitHub shaped oddly as nothing, not as the row's failure", async () => {
    const answer = await read(
      graphqlAnswer(
        queueSearch([
          queueNode(9, {
            baseRefName: "has..dots",
            author: { login: "" },
            title: "t".repeat(2000),
            viewerLatestReview: { state: "APPROVED", submittedAt: null, commit: null },
          }),
        ]),
      ),
    );
    expect(answer).toEqual({
      ok: true,
      value: {
        items: [
          row(9, {
            base: null,
            author: null,
            title: "t".repeat(1024),
            mine: { state: "approved", at: null, commit: null },
          }),
        ],
        total: 1,
      },
    });
  });

  it("reads a stacked pull request's layer, and a stack GitHub shaped oddly costs only the stack", async () => {
    const answer = await read(
      graphqlAnswer(
        queueSearch([
          queueNode(12, {
            stack: { number: 3, size: 2, baseRefName: "main" },
            stackEntry: { position: 2 },
          }),
          queueNode(11, { stack: { number: "3" }, stackEntry: { position: 1 } }),
        ]),
      ),
    );
    expect(answer).toEqual({
      ok: true,
      value: {
        items: [row(12, { stack: { number: 3, size: 2, trunk: "main", position: 2 } }), row(11)],
        total: 2,
      },
    });
  });

  it("reads the size and the teams asked, for Review automatically, and an odd one costs only that fact", async () => {
    const teamAsked = {
      nodes: [
        { requestedReviewer: { kind: "Team", combinedSlug: "acme/platform" } },
        { requestedReviewer: { kind: "User" } },
      ],
    };
    const answer = await read(
      graphqlAnswer(
        queueSearch([
          queueNode(12, { additions: 900, deletions: 340, reviewRequests: teamAsked }),
          queueNode(11, { additions: "many", reviewRequests: { nodes: "no" } }),
        ]),
      ),
    );
    expect(answer).toEqual({
      ok: true,
      value: {
        items: [row(12, { changedLines: 1240, teams: ["acme/platform"] }), row(11)],
        total: 2,
      },
    });
  });

  it("keeps an author's picture only from GitHub's avatar host", async () => {
    const answer = await read(
      graphqlAnswer(
        queueSearch([
          queueNode(21, {
            author: { login: "sam", avatarUrl: "https://avatars.githubusercontent.com/u/9?s=64" },
          }),
          queueNode(22, { author: { login: "lee", avatarUrl: "https://evil.example/u/9" } }),
        ]),
      ),
    );
    expect(answer).toEqual({
      ok: true,
      value: {
        items: [
          row(21, { avatar: "https://avatars.githubusercontent.com/u/9?s=64" }),
          row(22, { author: "lee" }),
        ],
        total: 2,
      },
    });
  });

  it("keeps the rows GitHub answered beside a withheld one", async () => {
    const answer = await read(
      graphqlAnswer(queueSearch([null, queueNode(501)]), [
        { type: "FORBIDDEN", path: ["search", "nodes", 0] },
      ]),
    );
    expect(answer).toEqual({ ok: true, value: { items: [row(501)], total: 2 } });
  });

  it("maps a GraphQL error by its type, never its message", async () => {
    expect(await read(graphqlAnswer(null, [{ type: "FORBIDDEN", path: ["search"] }]))).toEqual({
      ok: false,
      failure: { code: "forbidden" },
    });
    expect(await read(graphqlAnswer(null, [{ type: "SOMETHING_NEW", path: [] }]))).toEqual({
      ok: false,
      failure: { code: "badResponse", status: null },
    });
    expect(await read(graphqlAnswer({ search: null }))).toEqual({
      ok: false,
      failure: { code: "badResponse", status: null },
    });
  });
});

describe("answerQueue", () => {
  it("asks nothing and answers noToken with nobody to ask as", async () => {
    const { fake, client } = answering(graphqlAnswer(queueSearch(queueNodes())));
    const answer = await answerQueue(
      {},
      () => Promise.resolve({ kind: "nobody" }),
      createQueueReader(client).read,
    );
    expect(answer).toEqual({ ok: false, failure: { code: "noToken" } });
    expect(fake.calls).toHaveLength(0);
  });

  it("asks as the reader's gh under its login, fresh when asked to be", async () => {
    const asked: { auth: GitHubAuth; login: string; fresh: boolean | undefined }[] = [];
    const reader: QueueReader = (ask, options) => {
      asked.push({ ...ask, fresh: options.fresh });
      return Promise.resolve({ ok: true, value: FULL });
    };
    const ask = () => Promise.resolve({ kind: "me", auth: GH, login: SAM } as const);
    expect(await answerQueue({ fresh: true }, ask, reader)).toEqual({ ok: true, value: FULL });
    await answerQueue({}, ask, reader);
    expect(asked).toEqual([
      { auth: GH, login: "sam", fresh: true },
      { auth: GH, login: "sam", fresh: undefined },
    ]);
  });
});

describe("createQueueReader", () => {
  it("reuses an answer for a minute, per sign-in, and asks again when fresh", async () => {
    let clock = NOW;
    const { fake, client } = answering(graphqlAnswer(queueSearch(queueNodes())));
    const { read: reader } = createQueueReader(client, { now: () => clock });
    await reader({ auth: GH, login: SAM }, {});
    await reader({ auth: { kind: "gh", login: "SAM" }, login: QueueLogin.parse("SAM") }, {});
    expect(fake.calls).toHaveLength(1);
    await reader({ auth: { kind: "gh", login: "kim" }, login: QueueLogin.parse("kim") }, {});
    expect(fake.calls).toHaveLength(2);
    await reader({ auth: GH, login: SAM }, { fresh: true });
    expect(fake.calls).toHaveLength(3);
    clock += 60_000;
    await reader({ auth: GH, login: SAM }, {});
    expect(fake.calls).toHaveLength(4);
  });

  it("does not keep a failure", async () => {
    const { fake, client } = answering(
      graphqlAnswer(null, [{ type: "RATE_LIMITED", path: ["search"] }]),
    );
    const { read: reader, peek } = createQueueReader(client, { now: () => NOW });
    await reader({ auth: GH, login: SAM }, {});
    await reader({ auth: GH, login: SAM }, {});
    expect(fake.calls).toHaveLength(2);
    expect(peek({ auth: GH, login: SAM })).toBeNull();
  });

  it("lets the background check peek at the newest answer, with when it arrived, past the memo", async () => {
    let clock = NOW;
    const { fake, client } = answering(graphqlAnswer(queueSearch(queueNodes())));
    const { read: reader, peek } = createQueueReader(client, { now: () => clock });
    expect(peek({ auth: GH, login: SAM })).toBeNull();
    await reader({ auth: GH, login: SAM }, {});
    clock += 120_000;
    // Past the memo, and asked by nobody since: still what the window last drew.
    expect(peek({ auth: GH, login: SAM })).toEqual({ queue: FULL, at: NOW });
    expect(peek({ auth: { kind: "gh", login: "SAM" }, login: QueueLogin.parse("SAM") })).toEqual({
      queue: FULL,
      at: NOW,
    });
    // Another sign-in's answer is never this one's.
    expect(peek({ auth: { kind: "gh", login: "kim" }, login: QueueLogin.parse("kim") })).toBeNull();
    await reader({ auth: GH, login: SAM }, {});
    expect(peek({ auth: GH, login: SAM })).toEqual({ queue: FULL, at: NOW + 120_000 });
    expect(fake.calls).toHaveLength(2);
  });
});

describe("the queue through the reader's gh", () => {
  // The connection, the reader, the client and the gh transport over a real spawn of
  // `gh-fixture.ts`'s stand-in, which answers from a table the way gh 2.106.1 does. A newly
  // written executable is scanned by macOS on its first run (`gh/gh.test.ts` says how long that
  // has taken), hence the budget on this one test rather than on the file.
  it(
    "hands gh one POST of the pinned document, the search for its own login on stdin",
    { timeout: 120_000 },
    async () => {
      const made = createStandIn({
        version: "2.106.1",
        auth: signedInAs("octocat"),
        api: {
          "POST graphql ReviewQueue": [{ body: graphqlAnswer(queueSearch(queueNodes())) }],
        },
      });
      try {
        const gh = ghOf(made);
        const client = createGitHubClient({
          transport: gh.transport,
          userAgent: "Reviewer/test",
        });
        const connection = createGitHubConnection({
          gh,
          exposedBy: () => [],
          changed: () => {},
        });
        const answer = await answerQueue({}, connection.queueAsk, createQueueReader(client).read);
        expect(answer).toEqual({ ok: true, value: FULL });

        const apis = made.calls().filter((call) => call.argv[0] === "api");
        expect(apis.map((call) => call.argv)).toEqual([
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
        ]);
        expect(apis.map((call) => call.stdin)).toEqual([
          JSON.stringify({
            query: GRAPHQL.REVIEW_QUEUE,
            variables: {
              q: "is:pr is:open archived:false review-involves:octocat sort:updated-desc",
              first: 50,
            },
          }),
        ]);
        for (const call of made.calls()) {
          expect(Object.keys(call.env).filter((name) => /TOKEN/u.test(name))).toEqual([]);
        }
      } finally {
        made.remove();
      }
    },
  );
});
