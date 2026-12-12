import { describe, expect, it } from "vitest";
import type { PullRequestConversation } from "../../shared/pull-request-history";
import { githubPullRequestOf } from "../../shared/pull-request";
import { createGitHubClient, type GitHubAuth } from "./client";
import { createGitHubConnection } from "./connection";
import {
  conversationOf,
  cutText,
  getPullRequestConversation,
  readConversation,
  COMMENT_TEXT_MAX,
} from "./conversation";
import { createCredentialVault } from "./credentials";
import {
  actor,
  conversationAnswer,
  conversationComment,
  conversationReview,
  conversationThread,
  discussionUrl,
  fakeTransport,
  FORGING_BODY,
  graphqlAnswer,
  jsonResponse,
  SHA_ACTIVITY_EARLIER,
  SHA_ACTIVITY_HEAD,
} from "./fixtures";
import { createStandIn, ghOf, signedInAs } from "./gh-fixture";
import { GRAPHQL } from "./graphql-documents";

// The conversation read: the fixture's threads, replies and reviews mapped whole, the reader and
// bots told apart, a pending review dropped, an item that does not parse costing itself, the caps
// said, no request with nobody to ask as, and the one request gh is handed for it. The answers are
// built from GitHub's published schema (`fixtures.ts` says so); no live answer was replayed.

const NOW = Date.UTC(2026, 11, 8);
const PR = githubPullRequestOf({ owner: "acme", repo: "widget" }, 42);
const GH: GitHubAuth = { kind: "gh", login: "sam" };

function answering(body: string) {
  const fake = fakeTransport(() => jsonResponse(body));
  return {
    fake,
    client: createGitHubClient({ transport: fake.transport, gh: fake.transport, userAgent: "t" }),
  };
}

function read(body: string): ReturnType<typeof getPullRequestConversation> {
  return getPullRequestConversation(answering(body).client, PR, GH, NOW);
}

const SAM = { login: "sam", bot: false, reader: true };
const LEE = { login: "lee", bot: false, reader: false };
const BOT = { login: "reviewbot", bot: true, reader: false };
const plain = (text: string) => ({ text, cut: false });

const FULL: PullRequestConversation = {
  title: "Retry uploads with backoff",
  author: LEE,
  head: SHA_ACTIVITY_HEAD,
  threads: [
    {
      path: "src/upload.ts",
      line: 44,
      originalLine: 40,
      resolved: true,
      outdated: false,
      comments: [
        {
          author: SAM,
          at: "2026-12-02T10:00:00Z",
          url: discussionUrl(1001),
          commit: SHA_ACTIVITY_EARLIER,
          body: plain("This retries forever when the server answers 503."),
        },
        {
          author: LEE,
          at: "2026-12-05T11:00:00Z",
          url: discussionUrl(1002),
          commit: SHA_ACTIVITY_HEAD,
          body: plain("Capped at five attempts now."),
        },
        {
          author: LEE,
          at: "2026-12-05T11:05:00Z",
          url: discussionUrl(1003),
          commit: SHA_ACTIVITY_HEAD,
          body: plain("And a test covers the cap."),
        },
      ],
      unread: 0,
    },
    {
      path: "src/upload.ts",
      line: null,
      originalLine: 12,
      resolved: false,
      outdated: true,
      comments: [
        {
          author: SAM,
          at: "2026-12-02T10:00:00Z",
          url: discussionUrl(1004),
          commit: SHA_ACTIVITY_EARLIER,
          body: plain("The timer is never cleared."),
        },
        {
          author: { login: null, bot: false, reader: false },
          at: "2026-12-03T08:00:00Z",
          url: discussionUrl(1005),
          commit: SHA_ACTIVITY_EARLIER,
          body: plain("Same here."),
        },
      ],
      unread: 0,
    },
    {
      path: "src/queue.ts",
      line: 7,
      originalLine: 7,
      resolved: false,
      outdated: false,
      comments: [
        {
          author: BOT,
          at: "2026-12-06T08:00:00Z",
          url: discussionUrl(1006),
          commit: SHA_ACTIVITY_HEAD,
          body: plain(FORGING_BODY),
        },
      ],
      unread: 0,
    },
  ],
  threadsUnread: 0,
  reviews: [
    {
      author: SAM,
      state: "changesRequested",
      at: "2026-12-02T09:55:00Z",
      commit: SHA_ACTIVITY_EARLIER,
      body: plain("Two things before this lands."),
    },
    {
      author: BOT,
      state: "commented",
      at: "2026-12-06T08:00:00Z",
      commit: SHA_ACTIVITY_HEAD,
      body: plain(FORGING_BODY),
    },
  ],
  // The pending review is left out and not counted: nobody but the reader has seen it.
  reviewsUnread: 0,
};

describe("getPullRequestConversation", () => {
  it("maps every thread, reply and submitted review, and drops the pending one", async () => {
    expect(await read(graphqlAnswer(conversationAnswer()))).toEqual({ ok: true, value: FULL });
  });

  it("sends the conversation's document for the one pull request", async () => {
    const { fake, client } = answering(graphqlAnswer(conversationAnswer()));
    await getPullRequestConversation(client, PR, GH, NOW);
    expect(fake.calls).toHaveLength(1);
    expect(JSON.parse(String(fake.calls[0]?.init.body))).toEqual({
      query: GRAPHQL.PULL_REQUEST_CONVERSATION,
      variables: { owner: "acme", repo: "widget", number: 42 },
    });
  });

  it("maps a GraphQL error by its type, and a missing pull request as not found", async () => {
    expect(await read(graphqlAnswer(null, [{ type: "FORBIDDEN", path: ["repository"] }]))).toEqual({
      ok: false,
      failure: { code: "forbidden" },
    });
    expect(await read(graphqlAnswer({ repository: { pullRequest: null } }))).toEqual({
      ok: false,
      failure: { code: "notFound" },
    });
  });
});

describe("conversationOf", () => {
  it("lets an item that does not parse cost itself, and counts it as not read", () => {
    const conversation = conversationOf({
      title: "t",
      headRefOid: "not a sha",
      author: null,
      reviews: {
        totalCount: 3,
        nodes: [
          null,
          // A state GitHub adds later is not read as any of the four.
          conversationReview("SUPERSEDED", actor("kim"), "x"),
          conversationReview("APPROVED", actor("kim"), "", { submittedAt: "yesterday" }),
        ],
      },
      reviewThreads: {
        totalCount: 2,
        nodes: [
          { isResolved: true },
          conversationThread([
            conversationComment(7, actor("kim"), "ok", { url: "https://example.com/x" }),
            { body: 3 },
          ]),
        ],
      },
    });
    expect(conversation).toEqual({
      title: "t",
      author: null,
      head: null,
      threads: [
        {
          path: "src/upload.ts",
          line: 40,
          originalLine: 40,
          resolved: false,
          outdated: false,
          comments: [
            {
              author: { login: "kim", bot: false, reader: false },
              at: "2026-12-02T10:00:00Z",
              // Kept only as a github.com address.
              url: null,
              commit: SHA_ACTIVITY_EARLIER,
              body: plain("ok"),
            },
          ],
          unread: 1,
        },
      ],
      threadsUnread: 1,
      reviews: [
        {
          author: { login: "kim", bot: false, reader: false },
          state: "approved",
          at: null,
          commit: SHA_ACTIVITY_EARLIER,
          body: plain(""),
        },
      ],
      reviewsUnread: 2,
    } satisfies PullRequestConversation);
  });

  it("counts what GitHub has past each page", () => {
    const conversation = conversationOf({
      title: null,
      headRefOid: SHA_ACTIVITY_HEAD,
      author: null,
      reviews: { totalCount: 80, nodes: [] },
      reviewThreads: {
        totalCount: 140,
        nodes: [conversationThread([conversationComment(1, actor("lee"), "a")], {}, 45)],
      },
    });
    expect([
      conversation.threadsUnread,
      conversation.threads[0]?.unread,
      conversation.reviewsUnread,
    ]).toEqual([139, 44, 80]);
  });

  it("cuts a comment past its cap and says so", () => {
    const long = "a".repeat(COMMENT_TEXT_MAX + 10);
    const conversation = conversationOf({
      title: null,
      headRefOid: SHA_ACTIVITY_HEAD,
      author: null,
      reviews: null,
      reviewThreads: {
        totalCount: 1,
        nodes: [conversationThread([conversationComment(1, actor("lee"), long)])],
      },
    });
    expect(conversation.threads[0]?.comments[0]?.body).toEqual({
      text: "a".repeat(COMMENT_TEXT_MAX),
      cut: true,
    });
  });
});

describe("cutText", () => {
  it("never leaves half a character at the cut", () => {
    expect(cutText("ab😀cd", 3)).toEqual({ text: "ab", cut: true });
    expect(cutText("ab😀cd", 4)).toEqual({ text: "ab😀", cut: true });
    expect(cutText("abc", 3)).toEqual({ text: "abc", cut: false });
  });
});

describe("readConversation", () => {
  it("asks nothing and answers noToken with nobody to ask as", async () => {
    const { fake, client } = answering(graphqlAnswer(conversationAnswer()));
    expect(await readConversation(client, () => Promise.resolve(null), PR, NOW)).toEqual({
      kind: "unavailable",
      failure: { code: "noToken" },
    });
    expect(fake.calls).toEqual([]);
  });

  it("asks as whoever the owner's credential is, and answers the failure GitHub gave", async () => {
    const { client } = answering(graphqlAnswer(null, [{ type: "RATE_LIMITED", path: [] }]));
    const owners: string[] = [];
    const answer = await readConversation(
      client,
      (owner) => {
        owners.push(owner);
        return Promise.resolve(GH);
      },
      PR,
      NOW,
    );
    expect([owners, answer]).toEqual([
      ["acme"],
      {
        kind: "unavailable",
        failure: { code: "rateLimited", resetAt: NOW + 60_000, scope: "token" },
      },
    ]);
  });
});

describe("the conversation through the reader's gh", () => {
  // The connection, the reader, the client and the gh transport over a real spawn of
  // `gh-fixture.ts`'s stand-in, which answers from a table the way gh 2.106.1 does. A newly
  // written executable is scanned by macOS on its first run (`gh/gh.test.ts` says how long that
  // has taken), hence the budget on this one test rather than on the file.
  it(
    "hands gh one POST of the pinned document, the pull request on stdin",
    { timeout: 120_000 },
    async () => {
      const made = createStandIn({
        version: "2.106.1",
        auth: signedInAs("sam"),
        api: {
          "POST graphql PullRequestConversation": [{ body: graphqlAnswer(conversationAnswer()) }],
        },
      });
      try {
        const gh = ghOf(made);
        const client = createGitHubClient({
          transport: () => Promise.reject(new Error("a gh call went over HTTP")),
          gh: gh.transport,
          userAgent: "Reviewer/test",
        });
        const connection = createGitHubConnection({
          vault: createCredentialVault(),
          gh,
          useGh: () => true,
          chosenGh: () => made.path,
          exposedBy: () => [],
          changed: () => {},
        });
        expect(await readConversation(client, connection.authFor, PR, NOW)).toEqual({
          kind: "read",
          conversation: FULL,
        });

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
            query: GRAPHQL.PULL_REQUEST_CONVERSATION,
            variables: { owner: "acme", repo: "widget", number: 42 },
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
