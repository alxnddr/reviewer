import { describe, expect, it } from "vitest";
import {
  apiPath,
  createGitHubClient,
  tokenAuth,
  type GitHubAuth,
  type GitHubTransport,
} from "../client";
import { jsonResponse } from "../fixtures";
import { GRAPHQL } from "../graphql-documents";
import {
  ApiPath,
  createIncludeParser,
  ghCallFor,
  ghStdin,
  parseGhVersion,
  versionAtLeast,
  type GhCallResult,
  type IncludeRead,
} from "./call";
import type { GhVersion } from "../../../shared/github-posting";

// What `client.ts` sends, turned into a gh call or refused, and gh's `--include` head read back.
// The requests are the client's own — a capturing transport records exactly what it would hand
// the gh transport — so the conversion is tested against the shapes it will meet, not against
// hand-written ones. The argv for each call is held to a literal in `never-submit.test.ts`.

const V2_106: GhVersion = { major: 2, minor: 106, patch: 1 };
const V2_90: GhVersion = { major: 2, minor: 90, patch: 0 };

const GH: GitHubAuth = { kind: "gh", login: "octocat" };

/** Every request a client sends, through a transport that answers `answer`. */
function capturing(answer: () => Response = () => jsonResponse("{}")): {
  transport: GitHubTransport;
  sent: { url: string; init: RequestInit }[];
} {
  const sent: { url: string; init: RequestInit }[] = [];
  return {
    transport: (url, init) => {
      sent.push({ url, init });
      return Promise.resolve(answer());
    },
    sent,
  };
}

function callsFor(sent: { url: string; init: RequestInit }[], version = V2_106): GhCallResult[] {
  return sent.map(({ url, init }) => ghCallFor(url, init, version));
}

const path = (text: string): ApiPath => ApiPath.parse(text);

describe("ghCallFor, on what client.ts sends", () => {
  it("turns a JSON GET into a get with its path and query", async () => {
    const { transport, sent } = capturing();
    const client = createGitHubClient({ transport, gh: transport, userAgent: "t" });
    await client.send({
      path: apiPath("search", "issues"),
      query: { q: "is:pr is:open review-requested:@me", per_page: "50" },
      media: "json",
      auth: GH,
      resource: "search",
      maxBytes: 1024,
    });
    expect(callsFor(sent)).toEqual([
      {
        ok: true,
        call: {
          kind: "get",
          path: "/search/issues?q=is%3Apr+is%3Aopen+review-requested%3A%40me&per_page=50",
          accept: "json",
          etag: null,
          allowEscapes: false,
        },
      },
    ]);
  });

  it("asks for a diff with escape sequences allowed only from gh 2.97.0", async () => {
    const { transport, sent } = capturing();
    const client = createGitHubClient({ transport, gh: transport, userAgent: "t" });
    await client.send({
      path: apiPath("repos", "o", "r", "compare", `${"a".repeat(40)}...${"b".repeat(40)}`),
      media: "diff",
      auth: GH,
      resource: "core",
      maxBytes: 1024,
    });
    const get = {
      kind: "get",
      path: path(`/repos/o/r/compare/${"a".repeat(40)}...${"b".repeat(40)}`),
      accept: "diff",
      etag: null,
    };
    expect(callsFor(sent, V2_106)).toEqual([{ ok: true, call: { ...get, allowEscapes: true } }]);
    expect(callsFor(sent, V2_90)).toEqual([{ ok: true, call: { ...get, allowEscapes: false } }]);
  });

  it("repeats a kept ETag as If-None-Match", async () => {
    const { transport, sent } = capturing(() =>
      jsonResponse("{}", { headers: { etag: 'W/"abc"' } }),
    );
    const client = createGitHubClient({ transport, gh: transport, userAgent: "t" });
    const call = {
      path: "/user",
      media: "json",
      auth: GH,
      resource: "core",
      maxBytes: 64,
    } as const;
    await client.send(call);
    await client.send(call);
    expect(callsFor(sent).map((result) => (result.ok ? result.call : null))).toEqual([
      { kind: "get", path: "/user", accept: "json", etag: null, allowEscapes: false },
      { kind: "get", path: "/user", accept: "json", etag: 'W/"abc"', allowEscapes: false },
    ]);
  });

  it("carries a GraphQL document and its variables as the body, and nothing else", async () => {
    const { transport, sent } = capturing();
    const client = createGitHubClient({ transport, gh: transport, userAgent: "t" });
    await client.graphql(GH, GRAPHQL.COMMENT_STATE, { id: "PRRC_1" });
    expect(callsFor(sent)).toEqual([
      {
        ok: true,
        call: { kind: "graphql", document: GRAPHQL.COMMENT_STATE, variables: { id: "PRRC_1" } },
      },
    ]);
    // What gh reads on stdin is written from the call alone.
    const [made] = callsFor(sent);
    expect(made?.ok === true ? ghStdin(made.call) : null).toBe(
      JSON.stringify({ query: GRAPHQL.COMMENT_STATE, variables: { id: "PRRC_1" } }),
    );
  });

  it("refuses a request carrying the app's own credential", async () => {
    const { transport, sent } = capturing();
    const client = createGitHubClient({ transport, gh: transport, userAgent: "t" });
    await client.send({
      path: "/user",
      media: "json",
      auth: tokenAuth("acme", () => "github_pat_x"),
      resource: "core",
      maxBytes: 64,
    });
    expect(callsFor(sent)).toEqual([{ ok: false, refused: "authorization" }]);
  });
});

describe("ghCallFor refuses what gh must never be asked", () => {
  const GET: RequestInit = { method: "GET", headers: { Accept: "application/vnd.github+json" } };
  const graphqlInit = (body: unknown): RequestInit => ({
    method: "POST",
    headers: { Accept: "application/vnd.github+json", "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

  it("refuses any origin but the API's, and a path gh would read as a URL, placeholder or flag", () => {
    for (const url of [
      "https://github.com/user",
      "http://api.github.com/user",
      "https://api.github.com:8443/user",
      "https://x@api.github.com/user",
      "https://evil.github.com/user",
      "https://api.github.com/repos/:owner/r",
      "https://api.github.com/a#b",
      "not a url",
    ]) {
      expect(ghCallFor(url, GET, V2_106), url).toEqual({ ok: false, refused: "url" });
    }
  });

  it("never lets a placeholder through: the URL parser encodes braces, and a raw one is refused", () => {
    expect(ghCallFor("https://api.github.com/repos/{owner}/{repo}", GET, V2_106)).toEqual({
      ok: true,
      call: {
        kind: "get",
        path: "/repos/%7Bowner%7D/%7Brepo%7D",
        accept: "json",
        etag: null,
        allowEscapes: false,
      },
    });
    for (const raw of [
      "/repos/{owner}/r",
      "/repos/:owner/r",
      "//evil",
      "/a b",
      "-/x",
      "https://x",
    ]) {
      expect(ApiPath.safeParse(raw).success, raw).toBe(false);
    }
  });

  it("refuses any method but GET and the one POST to /graphql", () => {
    expect(ghCallFor("https://api.github.com/user", { ...GET, method: "PUT" }, V2_106)).toEqual({
      ok: false,
      refused: "method",
    });
    expect(
      ghCallFor(
        "https://api.github.com/repos/o/r/pulls/1/reviews",
        graphqlInit({ query: GRAPHQL.COMMENT_STATE, variables: {} }),
        V2_106,
      ),
    ).toEqual({ ok: false, refused: "url" });
    expect(ghCallFor("https://api.github.com/user", { ...GET, body: "{}" }, V2_106)).toEqual({
      ok: false,
      refused: "body",
    });
  });

  it("refuses a body that is not one of the documents, or carries more than query and variables", () => {
    for (const body of [
      { query: "mutation { submitPullRequestReview(input: {}) { x } }", variables: {} },
      { query: `${GRAPHQL.COMMENT_STATE} `, variables: {} },
      { query: GRAPHQL.COMMENT_STATE, variables: {}, operationName: "x" },
      { query: GRAPHQL.COMMENT_STATE },
    ]) {
      expect(
        ghCallFor("https://api.github.com/graphql", graphqlInit(body), V2_106),
        JSON.stringify(body).slice(0, 60),
      ).toEqual({ ok: false, refused: "document" });
    }
    expect(
      ghCallFor("https://api.github.com/graphql", { method: "POST", body: "{" }, V2_106),
    ).toEqual({ ok: false, refused: "body" });
  });

  it("refuses a header client.ts never sets, and an unknown media", () => {
    expect(
      ghCallFor(
        "https://api.github.com/user",
        { method: "GET", headers: { Accept: "application/vnd.github+json", "X-Extra": "1" } },
        V2_106,
      ),
    ).toEqual({ ok: false, refused: "header" });
    expect(
      ghCallFor(
        "https://api.github.com/user",
        { method: "GET", headers: { Accept: "text/html" } },
        V2_106,
      ),
    ).toEqual({ ok: false, refused: "media" });
  });

  it("sends a GET unconditional rather than repeat an ETag gh could misread", () => {
    expect(
      ghCallFor(
        "https://api.github.com/user",
        {
          method: "GET",
          headers: {
            Accept: "application/vnd.github+json",
            "If-None-Match": `"${"x".repeat(300)}"`,
          },
        },
        V2_106,
      ),
    ).toEqual({
      ok: true,
      call: { kind: "get", path: "/user", accept: "json", etag: null, allowEscapes: false },
    });
  });
});

describe("gh's version", () => {
  it("reads gh --version's first line", () => {
    expect(
      parseGhVersion(
        "gh version 2.106.1 (2026-12-03)\nhttps://github.com/cli/cli/releases/tag/v2.106.1\n",
      ),
    ).toEqual({ major: 2, minor: 106, patch: 1 });
    expect(parseGhVersion("gh version 2.81.0-rc.1 (2025-09-30)")).toEqual({
      major: 2,
      minor: 81,
      patch: 0,
    });
  });

  it("reads a DEV build or anything else as no version", () => {
    expect(parseGhVersion("gh version DEV")).toBeNull();
    expect(parseGhVersion("")).toBeNull();
    expect(parseGhVersion("hub version 2.14.2")).toBeNull();
  });

  it("orders versions part by part", () => {
    const least = { major: 2, minor: 81, patch: 0 };
    expect(versionAtLeast({ major: 2, minor: 81, patch: 0 }, least)).toBe(true);
    expect(versionAtLeast({ major: 2, minor: 80, patch: 9 }, least)).toBe(false);
    expect(versionAtLeast({ major: 3, minor: 0, patch: 0 }, least)).toBe(true);
    expect(versionAtLeast({ major: 1, minor: 99, patch: 99 }, least)).toBe(false);
  });
});

describe("the --include head", () => {
  const encode = (text: string): Uint8Array => new TextEncoder().encode(text);
  const HEAD =
    'HTTP/2.0 200 OK\nContent-Type: application/json; charset=utf-8\r\nEtag: W/"abc"\r\nX-Ratelimit-Remaining: 4999\r\n\r\n';

  function headOf(
    read: IncludeRead,
  ): { status: number; headers: Record<string, string>; rest: string } | null {
    return read.kind === "head"
      ? {
          status: read.head.status,
          headers: Object.fromEntries(read.head.headers.entries()),
          rest: new TextDecoder().decode(read.head.rest),
        }
      : null;
  }

  it("reads the status line, the headers and the body that came with them", () => {
    expect(headOf(createIncludeParser().push(encode(`${HEAD}{"login":"octocat"}`)))).toEqual({
      status: 200,
      headers: {
        "content-type": "application/json; charset=utf-8",
        etag: 'W/"abc"',
        "x-ratelimit-remaining": "4999",
      },
      rest: '{"login":"octocat"}',
    });
  });

  it("waits for the whole head, however the bytes are split", () => {
    const parser = createIncludeParser();
    const bytes = encode(`${HEAD}{}`);
    const reads = [...bytes].map((byte) => parser.push(Uint8Array.of(byte)));
    // The head is whole at its last byte, the blank line's `\n`, and not one byte before.
    const first = reads.findIndex((read) => read.kind === "head");
    expect(first).toBe(HEAD.length - 1);
    expect(reads.slice(0, first).every((read) => read.kind === "more")).toBe(true);
  });

  it("reads HTTP/1.1, a 304 with no body, and a head with no headers at all", () => {
    expect(
      headOf(createIncludeParser().push(encode('HTTP/1.1 304 Not Modified\nEtag: "x"\r\n\r\n'))),
    ).toEqual({ status: 304, headers: { etag: '"x"' }, rest: "" });
    expect(
      headOf(createIncludeParser().push(encode("HTTP/2.0 502 Bad Gateway\n\r\nbody"))),
    ).toEqual({ status: 502, headers: {}, rest: "body" });
  });

  it("keeps a header value's bytes rather than refusing a non-ASCII one", () => {
    const bytes = new Uint8Array([
      ...encode("HTTP/2.0 200 OK\nX-Test: caf"),
      0xe9,
      ...encode("\r\n\r\n"),
    ]);
    expect(headOf(createIncludeParser().push(bytes))?.headers).toEqual({ "x-test": "café" });
  });

  it("refuses what is not a head: no status line, a status out of range, a head too long", () => {
    expect(createIncludeParser().push(encode("gh: Not Found (HTTP 404)\n"))).toEqual({
      kind: "malformed",
    });
    expect(createIncludeParser().push(encode("HTTP/2.0 101 Switching\n\r\n"))).toEqual({
      kind: "malformed",
    });
    expect(createIncludeParser().push(encode("HTTP/2.0 200 OK\nNoColon\r\n\r\n"))).toEqual({
      kind: "malformed",
    });
    expect(createIncludeParser().push(encode(`HTTP/2.0 200 OK\nX: ${"a".repeat(70_000)}`))).toEqual(
      { kind: "malformed" },
    );
  });
});
