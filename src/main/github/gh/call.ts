import * as z from "zod";
import {
  GITHUB_ACCEPT,
  GITHUB_API_ORIGIN,
  GITHUB_API_VERSION,
  isAllowedUrl,
  type GitHubMedia,
} from "../client";
import { isGraphqlDocument, type GraphqlDocument } from "../graphql-documents";

// Every command line Reviewer can hand the reader's `gh`, and nothing else. Pure: no spawn, no
// I/O. `gh.ts` spawns, `transport.ts` turns `client.ts`'s requests into calls, and this file is
// the one place a `gh` argument is written.
//
// **Why a closed set.** With a pasted token, the never-submit guarantee is "`client.ts` can POST
// one thing" (`never-submit.test.ts`). `gh`'s token is the reader's whole account — `repo`,
// `read:org`, `gist`, unnarrowable — and `gh api` will send anything it is given with it. So the
// guarantee moves here: `GhCall` is a union of four shapes, `ghArgv` is a value-returning switch
// over it with no `default:`, and the test compares its answer for every shape to a literal. The
// app can produce these command lines and no others.
//
// **Only this file makes a call, and the call is all gh is sent.** A `GhCall` carries a brand
// keyed by a symbol this module does not export, so an object literal written anywhere else is
// not one — a type error, not a convention — and the only ways to get one are `GH_VERSION`,
// `GH_AUTH_STATUS` and `ghCallFor`. A GraphQL call carries its document (a `GraphqlDocument`)
// and its variables as data, and `ghStdin` is the one place they become the bytes gh reads: an
// earlier version carried the body as a string beside a `stdin` option `gh.ts` wrote as given,
// so a call `ghCallFor` had approved could go out with any body at all. `gh.ts` takes no stdin
// from anyone; it writes `ghStdin(call)`.
//
// **What each shape refuses, and why.** Each is a trap read in gh's own source (`cli/cli` at
// v2.106.1, `go-gh` at v2.17.1), where it is how the code behaves, not a documented promise:
//
//   - Only `api`, `auth status` and `--version`: no other subcommand can be built.
//   - `--hostname github.com` on every call: without it a reader signed in to one Enterprise
//     host has every call sent there, and one signed in elsewhere gets an anonymous github.com
//     answer that looks like success.
//   - A path, never a URL. `gh api` uses anything holding `://` as an absolute URL and sends the
//     github.com token to every `*.github.com` host; it fills `{owner}`-style and `:owner`-style
//     placeholders from the working directory. `ApiPath` refuses `://`, `:`, `{`, `}`, a leading
//     `-`, whitespace and control characters, and the path comes after `--`.
//   - A GraphQL body only on stdin, through `--input -`, sent byte for byte, and only a body
//     whose `query` is one of `graphql-documents.ts`'s constants (`ghStdin` writes it). Never `-f`/`-F`: `-F` reads a
//     file for any value starting with `@`, so an agent-written comment body could post a file
//     from the reader's disk, and it retypes `"42"` and `true`.
//   - Never `--cache` (it writes authenticated answers, mutations included, to disk), never
//     `--paginate`, and never a token flag: `auth status` is asked with `--json`, which prints no
//     token, and nothing here can ask for one.
//   - `--allow-escape-sequences` only on a diff, and only from gh 2.97.0, which refuses a diff
//     holding an escape byte on a pipe without it (older ones refuse the flag).
//
// **Reading the answer.** `--include` writes the status line ending `\n`, then each header
// ending `\r\n`, then a blank `\r\n`, then the body — to stdout, for every status, because `gh
// api` exits 1 for any status above 299 (a 304 and a GraphQL answer with `errors` included) and
// the exit code says nothing else. `createIncludeParser` reads that head as the bytes arrive.
//
// **Not yet run against a real gh.** These command lines, that `--include` layout and those exit
// codes were written from gh's source and have run only against `gh-stand-in.mjs`, which answers
// the way that source says gh would; the development machine has no gh, by its owner's choice.
// The first run against a real gh is the check none of this has had.

/** A gh release, as `gh --version` names it. */
export type GhVersion = { major: number; minor: number; patch: number };

/** The first gh whose `auth status --json hosts` exists: a machine-readable answer that never
 * holds a token and always exits 0. Older ones are `tooOld` (`gh.ts`). */
export const GH_MIN_VERSION: GhVersion = { major: 2, minor: 81, patch: 0 };

/** The first gh that refuses a diff with an escape byte on a pipe unless told to allow it — and
 * the first that knows `--allow-escape-sequences`. */
const GH_ESCAPES_VERSION: GhVersion = { major: 2, minor: 97, patch: 0 };

export function versionAtLeast(version: GhVersion, least: GhVersion): boolean {
  return (
    (version.major - least.major || version.minor - least.minor || version.patch - least.patch) >= 0
  );
}

/** `gh version 2.106.1 (2026-12-03)` → the release, or null for anything else (a `DEV` build
 * included, which is read as too old rather than guessed at). */
export function parseGhVersion(stdout: string): GhVersion | null {
  const match = /^gh version (\d+)\.(\d+)\.(\d+)/u.exec(stdout.trimStart());
  if (match === null) {
    return null;
  }
  const [major, minor, patch] = [match[1], match[2], match[3]].map(Number);
  return major === undefined || minor === undefined || patch === undefined
    ? null
    : { major, minor, patch };
}

/** The one host every call names. */
const GH_HOSTNAME = "github.com";

/** A REST path with its query, under the API origin: `/`-rooted, encoded, and holding nothing
 * `gh api` would read as a URL, a placeholder or an option. Made only by `ghCallFor`. */
export const ApiPath = z
  .string()
  .max(8192)
  // Visible ASCII only (a built URL's path and query are percent-encoded), `/`-rooted, not `//`.
  .regex(/^\/(?!\/)[!-~]*$/u)
  .refine((path) => !/[:{}#]/u.test(path))
  .brand<"ApiPath">();
export type ApiPath = z.infer<typeof ApiPath>;

/** An ETag as it may be repeated in a header: visible ASCII and spaces, short. Anything else is
 * not sent, and the GET goes out unconditional. */
const HeaderValue = z
  .string()
  .max(256)
  .regex(/^[ -~]+$/u);

/** Named by nothing outside this module: what makes a `GhCall` impossible to write elsewhere. */
declare const minted: unique symbol;

/** Everything the app can ask gh to do, before it is minted. */
type GhCallShape =
  | { kind: "version" }
  | { kind: "authStatus" }
  | { kind: "get"; path: ApiPath; accept: GitHubMedia; etag: string | null; allowEscapes: boolean }
  | {
      kind: "graphql";
      document: GraphqlDocument;
      variables: Readonly<Record<string, unknown>>;
    };

/** A call this module made: `GH_VERSION`, `GH_AUTH_STATUS`, or what `ghCallFor` answers. */
export type GhCall = GhCallShape & { readonly [minted]: true };

/** The one place a shape becomes a call, and the one type assertion `never-submit.test.ts` allows
 * this file. The brand exists only in the types, so nothing is added at runtime. */
function mint(shape: GhCallShape): GhCall {
  return shape as GhCall;
}

export const GH_VERSION: GhCall = mint({ kind: "version" });
export const GH_AUTH_STATUS: GhCall = mint({ kind: "authStatus" });

/** The command line for a call — the only place one is written. */
export function ghArgv(call: GhCall): readonly string[] {
  switch (call.kind) {
    case "version":
      return ["--version"];
    case "authStatus":
      return ["auth", "status", "--json", "hosts", "--hostname", GH_HOSTNAME, "--active"];
    case "get":
      return [
        "api",
        "--hostname",
        GH_HOSTNAME,
        "--method",
        "GET",
        "--include",
        "-H",
        `Accept: ${GITHUB_ACCEPT[call.accept]}`,
        "-H",
        `X-GitHub-Api-Version: ${GITHUB_API_VERSION}`,
        ...(call.etag === null ? [] : ["-H", `If-None-Match: ${call.etag}`]),
        ...(call.allowEscapes ? ["--allow-escape-sequences"] : []),
        "--",
        call.path,
      ];
    case "graphql":
      return [
        "api",
        "--hostname",
        GH_HOSTNAME,
        "--method",
        "POST",
        "--include",
        "--input",
        "-",
        "graphql",
      ];
  }
}

/** What gh reads on stdin for `call`: a GraphQL call's document and variables, serialized here
 * and nowhere else; nothing for the others. */
export function ghStdin(call: GhCall): string | null {
  return call.kind === "graphql"
    ? JSON.stringify({ query: call.document, variables: call.variables })
    : null;
}

/** Why a request could not become a call. Never shown to the reader: the transport throws, and
 * `client.ts` answers `network`, as it does for any transport that cannot send. */
export type GhRefusal =
  | "url"
  | "method"
  | "header"
  | "authorization"
  | "media"
  | "body"
  | "document";

export type GhCallResult = { ok: true; call: GhCall } | { ok: false; refused: GhRefusal };

/** The headers `client.ts` sets, by lowercase name. Any other is refused, so nothing a caller
 * adds can reach an argument. `authorization` is refused on its own: a call made as `gh` never
 * carries the app's own credential (`client.ts`'s `authHeaders`). */
const KNOWN_HEADERS = new Set([
  "accept",
  "user-agent",
  "x-github-api-version",
  "content-type",
  "if-none-match",
]);

/** `client.ts`'s GraphQL body: `{ query, variables }` and nothing else. */
const GraphqlBody = z.strictObject({
  query: z.string(),
  variables: z.record(z.string(), z.unknown()),
});

function mediaOf(accept: string | null): GitHubMedia | null {
  for (const media of ["json", "diff"] as const) {
    if (accept === GITHUB_ACCEPT[media]) {
      return media;
    }
  }
  return null;
}

/** What `client.ts` sends, as the call gh would make — or why it cannot be one. A GET to a path
 * under the API origin, or the one POST: a document from `graphql-documents.ts` to `/graphql`. */
export function ghCallFor(url: string, init: RequestInit, version: GhVersion): GhCallResult {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { ok: false, refused: "url" };
  }
  if (parsed.origin !== GITHUB_API_ORIGIN || !isAllowedUrl(parsed) || parsed.hash !== "") {
    return { ok: false, refused: "url" };
  }
  const headers = new Headers(init.headers);
  if (headers.has("authorization")) {
    return { ok: false, refused: "authorization" };
  }
  for (const name of headers.keys()) {
    if (!KNOWN_HEADERS.has(name)) {
      return { ok: false, refused: "header" };
    }
  }
  switch (init.method) {
    case "GET": {
      const path = ApiPath.safeParse(`${parsed.pathname}${parsed.search}`);
      if (!path.success) {
        return { ok: false, refused: "url" };
      }
      if (init.body !== undefined && init.body !== null) {
        return { ok: false, refused: "body" };
      }
      const accept = mediaOf(headers.get("accept"));
      if (accept === null) {
        return { ok: false, refused: "media" };
      }
      const etag = HeaderValue.safeParse(headers.get("if-none-match"));
      return {
        ok: true,
        call: mint({
          kind: "get",
          path: path.data,
          accept,
          etag: etag.success ? etag.data : null,
          allowEscapes: accept === "diff" && versionAtLeast(version, GH_ESCAPES_VERSION),
        }),
      };
    }
    case "POST": {
      if (parsed.pathname !== "/graphql" || parsed.search !== "") {
        return { ok: false, refused: "url" };
      }
      if (typeof init.body !== "string") {
        return { ok: false, refused: "body" };
      }
      let raw: unknown;
      try {
        raw = JSON.parse(init.body);
      } catch {
        return { ok: false, refused: "body" };
      }
      const body = GraphqlBody.safeParse(raw);
      if (!body.success || !isGraphqlDocument(body.data.query)) {
        return { ok: false, refused: "document" };
      }
      return {
        ok: true,
        call: mint({ kind: "graphql", document: body.data.query, variables: body.data.variables }),
      };
    }
    default:
      return { ok: false, refused: "method" };
  }
}

// --- the `--include` head ------------------------------------------------------------------

/** A head is a status line and a few dozen headers; anything longer is not one. */
const HEAD_MAX_BYTES = 64 * 1024;

/** `HTTP/2.0 200 OK` — Go's `resp.Proto` and `resp.Status`. HTTP/1.1 through some proxies. */
const STATUS_LINE = /^HTTP\/(?:1\.[01]|2(?:\.0)?) ([2-5]\d\d)(?: .*)?$/u;

const LF = 0x0a;
const CR = 0x0d;

/** The status, the headers, and the bytes of body that arrived with them. */
export type ParsedHead = { status: number; headers: Headers; rest: Uint8Array };

export type IncludeRead =
  | { kind: "head"; head: ParsedHead }
  | { kind: "more" }
  | { kind: "malformed" };

/** Bytes as the chars of the same codes — what `Headers` takes, where a UTF-8 decode would make
 * a non-ASCII value something it refuses. */
function byteString(bytes: Uint8Array): string {
  let text = "";
  for (const byte of bytes) {
    text += String.fromCodePoint(byte);
  }
  return text;
}

/** Where `\r\n\r\n` starts in `bytes` at or after `from`, or -1. */
function blankLineAt(bytes: Uint8Array, from: number): number {
  for (let index = from; index + 3 < bytes.length; index += 1) {
    if (
      bytes[index] === CR &&
      bytes[index + 1] === LF &&
      bytes[index + 2] === CR &&
      bytes[index + 3] === LF
    ) {
      return index;
    }
  }
  return -1;
}

function headersOf(text: string): Headers | null {
  const headers = new Headers();
  for (const line of text.split("\r\n")) {
    const colon = line.indexOf(":");
    if (colon <= 0) {
      return null;
    }
    try {
      headers.append(line.slice(0, colon), line.slice(colon + 1).trim());
    } catch {
      return null;
    }
  }
  return headers;
}

/** Reads `--include` output chunk by chunk until the head is whole. */
export function createIncludeParser(): { push: (chunk: Uint8Array) => IncludeRead } {
  let buffered = new Uint8Array(0);
  return {
    push: (chunk) => {
      const joined = new Uint8Array(buffered.length + chunk.length);
      joined.set(buffered);
      joined.set(chunk, buffered.length);
      buffered = joined;
      const tooLong = (): IncludeRead =>
        buffered.length > HEAD_MAX_BYTES ? { kind: "malformed" } : { kind: "more" };

      const statusEnd = buffered.indexOf(LF);
      if (statusEnd === -1) {
        return tooLong();
      }
      const status = STATUS_LINE.exec(byteString(buffered.subarray(0, statusEnd)).trimEnd());
      if (status?.[1] === undefined) {
        return { kind: "malformed" };
      }
      const after = statusEnd + 1;
      if (buffered.length < after + 2) {
        return tooLong();
      }
      // No headers at all: the blank line follows the status line at once.
      if (buffered[after] === CR && buffered[after + 1] === LF) {
        return {
          kind: "head",
          head: {
            status: Number(status[1]),
            headers: new Headers(),
            rest: buffered.slice(after + 2),
          },
        };
      }
      const blank = blankLineAt(buffered, after);
      if (blank === -1) {
        return tooLong();
      }
      const headers = headersOf(byteString(buffered.subarray(after, blank)));
      return headers === null
        ? { kind: "malformed" }
        : {
            kind: "head",
            head: { status: Number(status[1]), headers, rest: buffered.slice(blank + 4) },
          };
    },
  };
}
