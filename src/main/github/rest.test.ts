import { describe, expect, it } from "vitest";
import { PULL_REQUEST_BODY_MAX } from "../../shared/github-ipc";
import { githubPullRequestOf } from "../../shared/pull-request";
import { createGitHubClient } from "./client";
import {
  AS_GH,
  compareBody,
  fakeTransport,
  jsonResponse,
  notFoundResponse,
  pullRequestBody,
  SHA_HEAD,
  SHA_OTHER,
} from "./fixtures";
import { createPullRequestReader, getComparison, getPullRequestInfo, wireInfo } from "./rest";

// GitHub's documented JSON in, the app's wire shapes out — against answers cut from live ones
// (`fixtures.ts`), with no network.

const HELLO = githubPullRequestOf({ owner: "octocat", repo: "Hello-World" }, 1);

function github(respond: Parameters<typeof fakeTransport>[0]) {
  const fake = fakeTransport(respond);
  return {
    calls: fake.calls,
    client: createGitHubClient({ transport: fake.transport, userAgent: "Reviewer/test" }),
  };
}

describe("getComparison", () => {
  it("asks for the reviewed commit against the head, one commit per page, and keeps the counts", async () => {
    const { client, calls } = github(() => jsonResponse(compareBody()));
    expect(await getComparison(client, HELLO, SHA_OTHER, SHA_HEAD, AS_GH)).toEqual({
      ok: true,
      value: { status: "ahead", aheadBy: 2, behindBy: 0 },
    });
    expect(calls[0]?.url).toBe(
      `https://api.github.com/repos/octocat/Hello-World/compare/${SHA_OTHER}...${SHA_HEAD}?per_page=1`,
    );
  });

  it("answers a rewritten head as diverged, with both counts", async () => {
    const { client } = github(() =>
      jsonResponse(compareBody({ status: "diverged", ahead_by: 3, behind_by: 1 })),
    );
    expect(await getComparison(client, HELLO, SHA_OTHER, SHA_HEAD, AS_GH)).toEqual({
      ok: true,
      value: { status: "diverged", aheadBy: 3, behindBy: 1 },
    });
  });

  it("answers a reviewed commit GitHub no longer has as notFound", async () => {
    const { client } = github(() => notFoundResponse());
    expect(await getComparison(client, HELLO, SHA_OTHER, SHA_HEAD, AS_GH)).toEqual({
      ok: false,
      failure: { code: "notFound" },
    });
  });

  it("refuses a status it does not know rather than guessing at it", async () => {
    const { client } = github(() => jsonResponse(compareBody({ status: "sideways" })));
    expect(await getComparison(client, HELLO, SHA_OTHER, SHA_HEAD, AS_GH)).toEqual({
      ok: false,
      failure: { code: "badResponse", status: null },
    });
  });
});

describe("getPullRequestInfo", () => {
  it("asks for the pull request and keeps its title, state, author, branches, size and head", async () => {
    const { client, calls } = github(() => jsonResponse(pullRequestBody()));
    expect(await getPullRequestInfo(client, HELLO, AS_GH)).toEqual({
      ok: true,
      value: {
        title: "Edited README via GitHub",
        state: "closed",
        draft: false,
        base: "master",
        baseIsDefault: true,
        head: SHA_HEAD,
        author: "unoju",
        headRef: "patch-1",
        // `unoju:patch-1` into `octocat:master`: a fork.
        headOwner: "unoju",
        closedAt: null,
        mergedAt: null,
        additions: 6,
        deletions: 1,
        changedFiles: 1,
        body: "",
        baseSha: "553c2077f0edc3d5dc5d17262f6aa498e69d6f8e",
      },
    });
    expect(calls[0]?.url).toBe("https://api.github.com/repos/octocat/Hello-World/pulls/1");
  });

  it("names no fork owner for a branch of the base repository, in any case", async () => {
    const { client } = github(() =>
      jsonResponse(
        pullRequestBody({
          head: { label: "OctoCat:feature", ref: "feature", sha: SHA_HEAD },
          base: { label: "octocat:master", ref: "master", sha: SHA_OTHER },
        }),
      ),
    );
    expect(await getPullRequestInfo(client, HELLO, AS_GH)).toMatchObject({
      ok: true,
      value: { headRef: "feature", headOwner: null },
    });
  });

  it("says the base is not the default branch when the repository's default is another", async () => {
    const { client } = github(() =>
      jsonResponse(
        pullRequestBody({
          base: {
            label: "octocat:release",
            ref: "release",
            sha: SHA_OTHER,
            repo: { full_name: "octocat/Hello-World", default_branch: "master" },
          },
        }),
      ),
    );
    expect(await getPullRequestInfo(client, HELLO, AS_GH)).toMatchObject({
      ok: true,
      value: { base: "release", baseIsDefault: false },
    });
  });

  it("keeps GitHub's times and cuts a long description at the cap", async () => {
    const { client } = github(() =>
      jsonResponse(
        pullRequestBody({
          merged: true,
          merged_at: "2026-01-02T03:04:05Z",
          closed_at: "2026-01-02T03:04:05Z",
          body: "x".repeat(PULL_REQUEST_BODY_MAX + 10),
          user: null,
        }),
      ),
    );
    const read = await getPullRequestInfo(client, HELLO, AS_GH);
    expect(read).toMatchObject({
      ok: true,
      value: {
        state: "merged",
        mergedAt: "2026-01-02T03:04:05Z",
        closedAt: "2026-01-02T03:04:05Z",
        author: null,
      },
    });
    expect(read.ok && read.value.body).toBe("x".repeat(PULL_REQUEST_BODY_MAX));
  });

  it("calls a merged pull request merged, and a draft a draft", async () => {
    const merged = github(() =>
      jsonResponse(pullRequestBody({ merged: true, merged_at: "2026-01-01T00:00:00Z" })),
    );
    const draft = github(() => jsonResponse(pullRequestBody({ state: "open", draft: true })));
    expect(await getPullRequestInfo(merged.client, HELLO, AS_GH)).toMatchObject({
      ok: true,
      value: { state: "merged" },
    });
    expect(await getPullRequestInfo(draft.client, HELLO, AS_GH)).toMatchObject({
      ok: true,
      value: { state: "open", draft: true },
    });
  });

  it("leaves the base out when it is not a branch name git would take", async () => {
    const { client } = github(() =>
      jsonResponse(pullRequestBody({ base: { ref: "-rf", sha: SHA_HEAD } })),
    );
    expect(await getPullRequestInfo(client, HELLO, AS_GH)).toMatchObject({
      ok: true,
      value: { base: null },
    });
  });

  it("refuses a head that is not a full sha", async () => {
    const { client } = github(() =>
      jsonResponse(pullRequestBody({ head: { sha: "abc", ref: "x" } })),
    );
    expect((await getPullRequestInfo(client, HELLO, AS_GH)).ok).toBe(false);
  });

  it("answers a private repository, as an account without access sees it, as notFound", async () => {
    const { client } = github(() => notFoundResponse());
    expect(await getPullRequestInfo(client, HELLO, AS_GH)).toEqual({
      ok: false,
      failure: { code: "notFound" },
    });
  });
});

describe("createPullRequestReader", () => {
  it("reuses an answer for a minute, across spellings, and shares one in flight", async () => {
    let now = 0;
    const { client, calls } = github(() => jsonResponse(pullRequestBody()));
    const read = createPullRequestReader(client, { now: () => now });
    await Promise.all([
      read(HELLO, { auth: AS_GH }),
      read(githubPullRequestOf({ owner: "OCTOCAT", repo: "hello-world" }, 1), { auth: AS_GH }),
    ]);
    expect(calls).toHaveLength(1);
    now = 59_999;
    await read(HELLO, { auth: AS_GH });
    expect(calls).toHaveLength(1);
    now = 60_000;
    await read(HELLO, { auth: AS_GH });
    expect(calls).toHaveLength(2);
    // Another pull request is another answer.
    await read(githubPullRequestOf({ owner: "octocat", repo: "Hello-World" }, 2), { auth: AS_GH });
    expect(calls).toHaveLength(3);
  });

  it("keeps no failure", async () => {
    let missing = true;
    const { client, calls } = github(() =>
      missing ? notFoundResponse() : jsonResponse(pullRequestBody()),
    );
    const read = createPullRequestReader(client);
    expect((await read(HELLO, { auth: AS_GH })).ok).toBe(false);
    missing = false;
    expect((await read(HELLO, { auth: AS_GH })).ok).toBe(true);
    expect(calls).toHaveLength(2);
  });

  it("keeps the base sha in main", async () => {
    const { client } = github(() => jsonResponse(pullRequestBody()));
    const read = await createPullRequestReader(client)(HELLO, { auth: AS_GH });
    expect(read.ok && wireInfo(read.value)).not.toHaveProperty("baseSha");
  });

  it("asks again when the read must be fresh, and keeps that answer", async () => {
    const { client, calls } = github(() => jsonResponse(pullRequestBody()));
    const read = createPullRequestReader(client);
    await read(HELLO, { auth: AS_GH });
    await read(HELLO, { auth: AS_GH, fresh: true });
    expect(calls).toHaveLength(2);
    await read(HELLO, { auth: AS_GH });
    expect(calls).toHaveLength(2);
  });
});
