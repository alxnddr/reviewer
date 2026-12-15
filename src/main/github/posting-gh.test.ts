import { describe, expect, it } from "vitest";
import { postableDigest, type GitHubPostRecord } from "../../shared/github-posting";
import { postableComment } from "../../shared/postable-comment";
import { createGitHubClient } from "./client";
import { createGitHubConnection } from "./connection";
import { createDiffChecker } from "./diff-check";
import { createStandIn, ghOf, signedInAs, type StandIn } from "./gh-fixture";
import { DIFF_TYPE, HELLO_WORLD_DIFF, pullRequestBody, SHA_HEAD } from "./fixtures";
import { createPoster } from "./posting";
import { createPullRequestReader } from "./rest";
import { BASE_SHA } from "../../../test-support/posting/github-fixture";
import { ON, SESSION_ID, session } from "../../../test-support/posting/poster-fixture";

function posterThrough(made: StandIn): ReturnType<typeof createPoster> {
  const gh = ghOf(made);
  const client = createGitHubClient({ transport: gh.transport, userAgent: "Reviewer/test" });
  const connection = createGitHubConnection({ gh, exposedBy: () => [], changed: () => {} });
  const reader = createPullRequestReader(client, { memoMs: 0 });
  const records = new Map<string, GitHubPostRecord>();
  return createPoster({
    client,
    authFor: connection.authFor,
    readPullRequest: reader,
    indexAt: createDiffChecker(client, reader).indexAt,
    findSession: () => session([ON]),
    records: {
      read: (path) => Promise.resolve({ ok: true, record: records.get(path) ?? null }),
      write: (path, record) => {
        records.set(path, structuredClone(record));
        return Promise.resolve(true);
      },
      elsewhere: () => Promise.resolve({}),
    },
    includeEvidence: () => false,
    exposedBy: () => [],
    pause: () => Promise.resolve(),
    now: () => Date.UTC(2026, 9, 3),
  });
}

describe("posting through the reader's gh", () => {
  it(
    "posts a pending comment with gh signing every request, and hands gh no token",
    { timeout: 120_000 },
    async () => {
      const reviews = { nodes: [] };
      const made = createStandIn({
        version: "2.106.1",
        auth: signedInAs("octocat"),
        api: {
          "GET /repos/octocat/Hello-World/pulls/1": [
            {
              body: pullRequestBody({
                head: { sha: SHA_HEAD },
                base: { ref: "master", sha: BASE_SHA },
              }),
            },
          ],
          [`GET /repos/octocat/Hello-World/compare/${BASE_SHA}...${SHA_HEAD}`]: [
            { headers: { "content-type": DIFF_TYPE }, body: HELLO_WORLD_DIFF },
          ],
          "POST graphql PendingReview": [
            {
              body: JSON.stringify({
                data: {
                  repository: {
                    pullRequest: { id: "PR_node1", reviews, reviewThreads: { nodes: [] } },
                  },
                },
              }),
            },
          ],
          "POST graphql StartPendingReview": [
            {
              body: JSON.stringify({
                data: { addPullRequestReview: { pullRequestReview: { id: "PRR_review1" } } },
              }),
            },
          ],
          "POST graphql AddPendingThread": [
            {
              body: JSON.stringify({
                data: {
                  addPullRequestReviewThread: {
                    thread: {
                      id: "PRRT_thread1",
                      comments: { nodes: [{ id: "PRRC_comment1", state: "PENDING" }] },
                    },
                  },
                },
              }),
            },
          ],
        },
      });
      try {
        const poster = posterThrough(made);

        const answer = await poster.post({
          sessionId: SESSION_ID,
          comments: [{ id: ON.id, postable: postableDigest(ON.postable ?? "") }],
        });
        expect(answer).toMatchObject({
          ok: true,
          value: { outcomes: { [ON.id]: { kind: "posted" } } },
        });

        const apis = made.calls().filter((call) => call.argv[0] === "api");
        expect(
          apis.map((call) =>
            call.stdin === null
              ? call.argv.at(-1)
              : /^\s*\w+\s+(\w+)/u.exec(JSON.parse(call.stdin).query)?.[1],
          ),
        ).toEqual([
          "/repos/octocat/Hello-World/pulls/1",
          `/repos/octocat/Hello-World/compare/${BASE_SHA}...${SHA_HEAD}`,
          "PendingReview",
          "StartPendingReview",
          "AddPendingThread",
        ]);
        const thread = apis.at(-1);
        expect(JSON.parse(thread?.stdin ?? "null").variables).toEqual({
          reviewId: "PRR_review1",
          path: "README",
          line: 4,
          side: "RIGHT",
          startLine: 2,
          startSide: "RIGHT",
          body: postableComment(ON, {
            includeEvidence: false,
            references: {
              kind: "github",
              owner: "octocat",
              repo: "Hello-World",
              sha: SHA_HEAD,
              absentAtHead: new Set(),
            },
          }),
        });
        for (const call of made.calls()) {
          expect(call.argv.join(" ")).not.toMatch(/token|event|submit/iu);
          expect(call.stdin ?? "").not.toMatch(/"event"|submitPullRequestReview/u);
          expect(Object.keys(call.env).filter((name) => /TOKEN/u.test(name))).toEqual([]);
        }
      } finally {
        made.remove();
      }
    },
  );
  it(
    "submits through gh as asked, refusing an approval of the reader's own pull request first",
    { timeout: 120_000 },
    async () => {
      const prBody = (author: string): string =>
        pullRequestBody({
          head: { sha: SHA_HEAD },
          base: { ref: "master", sha: BASE_SHA },
          user: { login: author },
        });
      const pendingAnswer = (reviews: unknown[]): { body: string } => ({
        body: JSON.stringify({
          data: {
            repository: {
              pullRequest: {
                id: "PR_node1",
                reviews: { nodes: reviews },
                reviewThreads: { nodes: [] },
              },
            },
          },
        }),
      });
      const made = createStandIn({
        version: "2.106.1",
        auth: signedInAs("octocat"),
        api: {
          "GET /repos/octocat/Hello-World/pulls/1": [
            { body: prBody("octocat") },
            { body: prBody("unoju") },
          ],
          [`GET /repos/octocat/Hello-World/compare/${BASE_SHA}...${SHA_HEAD}`]: [
            { headers: { "content-type": DIFF_TYPE }, body: HELLO_WORLD_DIFF },
          ],
          "POST graphql PendingReview": [
            pendingAnswer([]),
            pendingAnswer([
              {
                id: "PRR_review1",
                viewerDidAuthor: true,
                commit: { oid: SHA_HEAD },
                comments: {
                  pageInfo: { hasNextPage: false },
                  nodes: [
                    {
                      id: "PRRC_comment1",
                      path: "README",
                      line: 4,
                      originalLine: 4,
                      startLine: 2,
                      originalStartLine: 2,
                      body: "x",
                    },
                  ],
                },
              },
            ]),
          ],
          "POST graphql StartPendingReview": [
            {
              body: JSON.stringify({
                data: { addPullRequestReview: { pullRequestReview: { id: "PRR_review1" } } },
              }),
            },
          ],
          "POST graphql AddPendingThread": [
            {
              body: JSON.stringify({
                data: {
                  addPullRequestReviewThread: {
                    thread: {
                      id: "PRRT_thread1",
                      comments: { nodes: [{ id: "PRRC_comment1", state: "PENDING" }] },
                    },
                  },
                },
              }),
            },
          ],
          "POST graphql SubmitReview": [
            {
              body: JSON.stringify({
                data: {
                  submitPullRequestReview: {
                    pullRequestReview: { id: "PRR_review1", state: "APPROVED" },
                  },
                },
              }),
            },
          ],
        },
      });
      try {
        const poster = posterThrough(made);
        const request = {
          sessionId: SESSION_ID,
          comments: [{ id: ON.id, postable: postableDigest(ON.postable ?? "") }],
          submitAs: "approve" as const,
          summary: "Ship it.",
        };

        expect(await poster.submit(request)).toEqual({
          ok: false,
          failure: { code: "ownPullRequest" },
        });
        expect(await poster.submit(request)).toMatchObject({
          ok: true,
          value: { notSubmitted: null, post: { outcomes: { [ON.id]: { kind: "posted" } } } },
        });

        const graphqlCalls = made
          .calls()
          .filter((call) => call.argv[0] === "api" && call.stdin !== null)
          .map((call) => JSON.parse(call.stdin ?? "null") as { query: string; variables: unknown });
        const mutations = graphqlCalls.filter((call) => /^\s*mutation/u.test(call.query));
        expect(mutations.map((call) => /^\s*\w+\s+(\w+)/u.exec(call.query)?.[1])).toEqual([
          "StartPendingReview",
          "AddPendingThread",
          "SubmitReview",
        ]);
        expect(mutations.at(-1)?.variables).toEqual({
          reviewId: "PRR_review1",
          submitAs: "APPROVE",
          body: "Ship it.",
        });
        for (const call of made.calls()) {
          expect(call.argv.join(" ")).not.toMatch(/token/iu);
          expect(Object.keys(call.env).filter((name) => /TOKEN/u.test(name))).toEqual([]);
        }
      } finally {
        made.remove();
      }
    },
  );
});
