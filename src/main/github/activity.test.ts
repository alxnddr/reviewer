import { describe, expect, it } from "vitest";
import type { GitHubPullRequestActivity } from "../../shared/github-ipc";
import { githubPullRequestOf } from "../../shared/pull-request";
import {
  answerActivity,
  createActivityReader,
  getPullRequestActivity,
  type ActivityReader,
} from "./activity";
import { createGitHubClient, type GitHubAuth } from "./client";
import {
  activityPullRequest,
  checkRunNode,
  fakeTransport,
  graphqlAnswer,
  jsonResponse,
  reviewNode,
  SHA_ACTIVITY_EARLIER,
  SHA_ACTIVITY_HEAD,
  statusContextNode,
  threadNode,
} from "./fixtures";
import { GRAPHQL } from "./graphql-documents";

// The activity read: every part mapped to the wire, each part standing alone when GitHub withholds
// or misshapes it, errors read by type, and no request at all with nobody to ask as. The answers
// are built from GitHub's published schema (`fixtures.ts` says so); no live answer was replayed.

const NOW = Date.UTC(2026, 11, 7);
const PR = githubPullRequestOf({ owner: "acme", repo: "widget" }, 482);
const GH: GitHubAuth = { kind: "gh", login: "sam" };

function answering(body: string) {
  const fake = fakeTransport(() => jsonResponse(body));
  return {
    fake,
    client: createGitHubClient({ transport: fake.transport, userAgent: "t" }),
  };
}

/** The data of a whole answer around one pull request. */
function data(pullRequest: unknown): unknown {
  return { repository: { pullRequest } };
}

function read(body: string): ReturnType<typeof getPullRequestActivity> {
  return getPullRequestActivity(answering(body).client, PR, GH, NOW);
}

/** The full fixture's activity, as the wire has it — the expectation every part-level test
 * starts from. */
const FULL: GitHubPullRequestActivity = {
  head: SHA_ACTIVITY_HEAD,
  checks: {
    state: "failing",
    counts: { passing: 3, failing: 1, running: 0, skipped: 0 },
    checks: [
      { name: "build", outcome: "passing", url: "https://github.com/acme/widget/runs/1" },
      { name: "lint", outcome: "passing", url: "https://github.com/acme/widget/runs/2" },
      { name: "e2e (linux)", outcome: "failing", url: "https://github.com/acme/widget/runs/3" },
      { name: "ci/deploy-preview", outcome: "passing", url: null },
    ],
  },
  reviews: [
    { login: "lee", bot: false, state: "approved", at: "2026-12-06T10:15:00Z" },
    { login: "kim", bot: false, state: "changesRequested", at: "2026-12-06T10:15:00Z" },
    { login: "coderabbitai", bot: true, state: "commented", at: "2026-12-06T10:15:00Z" },
  ],
  requested: [
    { kind: "user", name: "sam" },
    { kind: "team", name: "platform" },
  ],
  threads: [
    {
      path: "src/queue.ts",
      side: "RIGHT",
      resolved: false,
      outdated: false,
      lines: { start: 42, end: 42 },
      original: { commit: SHA_ACTIVITY_EARLIER, lines: { start: 40, end: 40 } },
      author: "lee",
      bot: false,
      url: "https://github.com/acme/widget/pull/482#discussion_r1001",
    },
    {
      path: "src/api.ts",
      side: "RIGHT",
      resolved: true,
      outdated: false,
      lines: { start: 8, end: 10 },
      original: { commit: SHA_ACTIVITY_HEAD, lines: { start: 8, end: 10 } },
      author: "coderabbitai",
      bot: true,
      url: "https://github.com/acme/widget/pull/482#discussion_r1002",
    },
  ],
  threadCount: 2,
  closes: [
    {
      number: 470,
      title: "Uploads fail on a flaky network",
      url: "https://github.com/acme/widget/issues/470",
      repository: null,
    },
    {
      number: 12,
      title: "Write the retry guide",
      url: "https://github.com/acme/handbook/issues/12",
      repository: { owner: "acme", repo: "handbook" },
    },
  ],
};

describe("getPullRequestActivity", () => {
  it("maps every part of a full answer", async () => {
    expect(await read(graphqlAnswer(data(activityPullRequest())))).toEqual({
      ok: true,
      value: FULL,
    });
  });

  it("posts the activity query, and only it, with the pull request's names", async () => {
    const { fake, client } = answering(graphqlAnswer(data(activityPullRequest())));
    await getPullRequestActivity(client, PR, GH, NOW);
    expect(fake.calls).toHaveLength(1);
    expect(JSON.parse(String(fake.calls[0]?.init.body))).toEqual({
      query: GRAPHQL.PULL_REQUEST_ACTIVITY,
      variables: { owner: "acme", repo: "widget", number: 482 },
    });
  });

  it("answers the rest when GitHub withholds the checks", async () => {
    const withheld = activityPullRequest({
      commits: { nodes: [{ commit: { oid: SHA_ACTIVITY_HEAD, statusCheckRollup: null } }] },
    });
    const answer = await read(
      graphqlAnswer(data(withheld), [
        {
          type: "FORBIDDEN",
          path: ["repository", "pullRequest", "commits", "nodes", 0, "commit", "statusCheckRollup"],
        },
      ]),
    );
    expect(answer).toEqual({ ok: true, value: { ...FULL, checks: null } });
  });

  it("says a commit with no checks has none, rather than that GitHub withheld them", async () => {
    const none = activityPullRequest({
      commits: { nodes: [{ commit: { oid: SHA_ACTIVITY_HEAD, statusCheckRollup: null } }] },
    });
    expect(await read(graphqlAnswer(data(none)))).toEqual({
      ok: true,
      value: {
        ...FULL,
        checks: {
          state: "none",
          counts: { passing: 0, failing: 0, running: 0, skipped: 0 },
          checks: [],
        },
      },
    });
  });

  it("keeps GitHub's count of every thread past the hundred it names", async () => {
    const nodes = Array.from({ length: 100 }, (_, index) => threadNode({ line: index + 1 }));
    const many = activityPullRequest({ reviewThreads: { totalCount: 250, nodes } });
    const answer = await read(graphqlAnswer(data(many)));
    expect(answer.ok && answer.value.threadCount).toBe(250);
    expect(answer.ok && answer.value.threads?.length).toBe(100);
  });

  it("names a team, an app and a placeholder account as requested, and drops a kind it does not know", async () => {
    const requests = activityPullRequest({
      reviewRequests: {
        nodes: [
          { requestedReviewer: { kind: "Team", name: "platform" } },
          { requestedReviewer: { kind: "EnterpriseTeam", name: "Security" } },
          { requestedReviewer: { kind: "Bot", login: "copilot" } },
          { requestedReviewer: { kind: "Mannequin", login: "old-import" } },
          { requestedReviewer: { kind: "Something", login: "x" } },
          { requestedReviewer: null },
        ],
      },
    });
    const answer = await read(graphqlAnswer(data(requests)));
    expect(answer.ok && answer.value.requested).toEqual([
      { kind: "team", name: "platform" },
      { kind: "team", name: "Security" },
      { kind: "bot", name: "copilot" },
      { kind: "user", name: "old-import" },
    ]);
  });

  it("keeps a deleted account's review and thread, with no name", async () => {
    const ghost = activityPullRequest({
      latestOpinionatedReviews: { nodes: [] },
      latestReviews: { nodes: [reviewNode(null, "APPROVED")] },
      reviewThreads: {
        totalCount: 1,
        nodes: [
          threadNode({
            comments: {
              nodes: [
                {
                  url: "https://github.com/acme/widget/pull/482#discussion_r9",
                  author: null,
                  originalCommit: null,
                },
              ],
            },
          }),
        ],
      },
    });
    const answer = await read(graphqlAnswer(data(ghost)));
    expect(answer.ok && answer.value.reviews).toEqual([
      { login: null, bot: false, state: "approved", at: "2026-12-06T10:15:00Z" },
    ]);
    expect(answer.ok && answer.value.threads?.[0]).toMatchObject({
      author: null,
      bot: false,
      original: null,
    });
  });

  it("lets a later comment from a reviewer keep their approval, and drops pending and dismissed reviews", async () => {
    const reviews = activityPullRequest({
      latestOpinionatedReviews: { nodes: [reviewNode("lee", "APPROVED")] },
      latestReviews: {
        nodes: [
          reviewNode("Lee", "COMMENTED"),
          reviewNode("mira", "DISMISSED"),
          reviewNode("sam", "PENDING"),
          reviewNode("kim", "SOMETHING_NEW"),
        ],
      },
    });
    const answer = await read(graphqlAnswer(data(reviews)));
    expect(answer.ok && answer.value.reviews).toEqual([
      { login: "lee", bot: false, state: "approved", at: "2026-12-06T10:15:00Z" },
    ]);
  });

  it("reads each check's standing, and links only a page on github.com", async () => {
    const checks = activityPullRequest({
      commits: {
        nodes: [
          {
            commit: {
              oid: SHA_ACTIVITY_HEAD,
              statusCheckRollup: {
                state: "PENDING",
                contexts: {
                  totalCount: 6,
                  checkRunCountsByState: null,
                  statusContextCountsByState: null,
                  nodes: [
                    checkRunNode("build", "IN_PROGRESS", null, 1),
                    checkRunNode("deploy", "COMPLETED", "CANCELLED", 2),
                    checkRunNode("docs", "COMPLETED", "SKIPPED", 3),
                    {
                      ...checkRunNode("vercel", "COMPLETED", "SUCCESS"),
                      url: "https://vercel.com/x",
                    },
                    statusContextNode("ci/legacy", "EXPECTED"),
                    { kind: "CheckRun", name: "broken" },
                  ],
                },
              },
            },
          },
        ],
      },
    });
    const answer = await read(graphqlAnswer(data(checks)));
    expect(answer.ok && answer.value.checks).toEqual({
      state: "running",
      // No counts from GitHub: the named ones are counted instead.
      counts: { passing: 1, failing: 1, running: 2, skipped: 1 },
      checks: [
        { name: "build", outcome: "running", url: "https://github.com/acme/widget/runs/1" },
        { name: "deploy", outcome: "failing", url: "https://github.com/acme/widget/runs/2" },
        { name: "docs", outcome: "skipped", url: "https://github.com/acme/widget/runs/3" },
        { name: "vercel", outcome: "passing", url: null },
        { name: "ci/legacy", outcome: "running", url: null },
      ],
    });
  });

  it("counts by GitHub's own states when it gives them, past the checks it names", async () => {
    const checks = activityPullRequest({
      commits: {
        nodes: [
          {
            commit: {
              oid: SHA_ACTIVITY_HEAD,
              statusCheckRollup: {
                state: "SUCCESS",
                contexts: {
                  totalCount: 130,
                  checkRunCountsByState: [
                    { state: "SUCCESS", count: 120 },
                    { state: "SKIPPED", count: 4 },
                    { state: "NEW_STATE", count: 1 },
                  ],
                  statusContextCountsByState: [{ state: "SUCCESS", count: 5 }],
                  nodes: [checkRunNode("build", "COMPLETED", "SUCCESS")],
                },
              },
            },
          },
        ],
      },
    });
    const answer = await read(graphqlAnswer(data(checks)));
    expect(answer.ok && answer.value.checks?.counts).toEqual({
      passing: 125,
      failing: 0,
      running: 0,
      skipped: 4,
    });
  });

  it("costs a part that does not parse that part alone", async () => {
    const odd = activityPullRequest({
      reviewRequests: { nodes: "not a list" },
      closingIssuesReferences: null,
    });
    expect(await read(graphqlAnswer(data(odd)))).toEqual({
      ok: true,
      value: { ...FULL, requested: null, closes: null },
    });
  });

  it("reads the stack the pull request is a layer of, bottom first, leaving out a withheld layer", async () => {
    const stacked = activityPullRequest({
      stack: {
        size: 3,
        baseRefName: "main",
        entries: {
          nodes: [
            { position: 3, pullRequest: { number: 483, title: "Top", state: "OPEN" } },
            null,
            { position: 1, pullRequest: { number: 481, title: "Bottom", state: "MERGED" } },
            { position: 2, pullRequest: { number: 482, title: "Middle", state: "OPEN" } },
          ],
        },
      },
      stackEntry: { position: 2 },
    });
    expect(await read(graphqlAnswer(data(stacked)))).toEqual({
      ok: true,
      value: {
        ...FULL,
        stack: {
          size: 3,
          trunk: "main",
          position: 2,
          layers: [
            { position: 1, number: 481, title: "Bottom", state: "merged" },
            { position: 2, number: 482, title: "Middle", state: "open" },
            { position: 3, number: 483, title: "Top", state: "open" },
          ],
        },
      },
    });
  });

  it("drops an issue whose address is not on github.com", async () => {
    const closes = activityPullRequest({
      closingIssuesReferences: {
        nodes: [
          {
            number: 1,
            title: "Elsewhere",
            url: "http://github.com/acme/widget/issues/1",
            repository: { nameWithOwner: "acme/widget" },
          },
          {
            number: 2,
            title: "Here",
            url: "https://github.com/Acme/Widget/issues/2",
            repository: { nameWithOwner: "Acme/Widget" },
          },
        ],
      },
    });
    const answer = await read(graphqlAnswer(data(closes)));
    expect(answer.ok && answer.value.closes).toEqual([
      {
        number: 2,
        title: "Here",
        url: "https://github.com/Acme/Widget/issues/2",
        repository: null,
      },
    ]);
  });

  it("maps a GraphQL error by its type, never its message", async () => {
    expect(
      await read(
        graphqlAnswer({ repository: null }, [{ type: "NOT_FOUND", path: ["repository"] }]),
      ),
    ).toEqual({ ok: false, failure: { code: "notFound" } });
    expect(await read(graphqlAnswer(null, [{ type: "FORBIDDEN", path: ["repository"] }]))).toEqual({
      ok: false,
      failure: { code: "forbidden" },
    });
    expect(await read(graphqlAnswer(data(null)))).toEqual({
      ok: false,
      failure: { code: "notFound" },
    });
  });
});

describe("answerActivity", () => {
  it("asks nothing and answers noToken with nobody to ask as", async () => {
    const { fake, client } = answering(graphqlAnswer(data(activityPullRequest())));
    const answer = await answerActivity(
      { pullRequest: PR },
      () => Promise.resolve(null),
      createActivityReader(client),
    );
    expect(answer).toEqual({ ok: false, failure: { code: "noToken" } });
    expect(fake.calls).toHaveLength(0);
  });

  it("asks as the credential for the pull request's owner, fresh when asked to be", async () => {
    const asked: { owner: string; fresh: boolean | undefined }[] = [];
    const reader: ActivityReader = (_pr, options) => {
      asked.push({ owner: options.auth.kind, fresh: options.fresh });
      return Promise.resolve({ ok: true, value: FULL });
    };
    const authFor = (): Promise<GitHubAuth> => Promise.resolve(GH);
    expect(await answerActivity({ pullRequest: PR, fresh: true }, authFor, reader)).toEqual({
      ok: true,
      value: FULL,
    });
    await answerActivity({ pullRequest: PR }, authFor, reader);
    expect(asked).toEqual([
      { owner: "gh", fresh: true },
      { owner: "gh", fresh: undefined },
    ]);
  });
});

describe("createActivityReader", () => {
  it("reuses an answer for a minute, per credential, and asks again when fresh", async () => {
    let clock = NOW;
    const { fake, client } = answering(graphqlAnswer(data(activityPullRequest())));
    const reader = createActivityReader(client, { now: () => clock });
    await reader(PR, { auth: GH });
    await reader(githubPullRequestOf({ owner: "ACME", repo: "Widget" }, 482), { auth: GH });
    expect(fake.calls).toHaveLength(1);
    await reader(PR, { auth: { kind: "gh", login: "kim" } });
    expect(fake.calls).toHaveLength(2);
    await reader(PR, { auth: GH, fresh: true });
    expect(fake.calls).toHaveLength(3);
    clock += 60_000;
    await reader(PR, { auth: GH });
    expect(fake.calls).toHaveLength(4);
  });

  it("does not keep a failure", async () => {
    const { fake, client } = answering(
      graphqlAnswer(null, [{ type: "RATE_LIMITED", path: ["repository"] }]),
    );
    const reader = createActivityReader(client, { now: () => NOW });
    await reader(PR, { auth: GH });
    await reader(PR, { auth: GH });
    expect(fake.calls).toHaveLength(2);
  });
});
