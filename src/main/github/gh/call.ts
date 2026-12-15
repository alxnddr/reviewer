import * as z from "zod";
import {
  GITHUB_ACCEPT,
  GITHUB_API_ORIGIN,
  GITHUB_API_VERSION,
  isAllowedUrl,
  type GitHubMedia,
} from "../client";
import { isGraphqlDocument, type GraphqlDocument } from "../graphql-documents";
import type { GhVersion } from "../../../shared/github-posting";

const GH_ESCAPES_VERSION: GhVersion = { major: 2, minor: 97, patch: 0 };

export function versionAtLeast(version: GhVersion, least: GhVersion): boolean {
  return (
    (version.major - least.major || version.minor - least.minor || version.patch - least.patch) >= 0
  );
}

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

// Without --hostname, a gh signed in to an Enterprise host sends every call there.
const GH_HOSTNAME = "github.com";

// gh api treats "://" as a URL (sending the token to any *.github.com host) and fills {owner}/:owner placeholders from cwd.
export const ApiPath = z
  .string()
  .max(8192)
  .regex(/^\/(?!\/)[!-~]*$/u)
  .refine((path) => !/[:{}#]/u.test(path))
  .brand<"ApiPath">();
export type ApiPath = z.infer<typeof ApiPath>;

const HeaderValue = z
  .string()
  .max(256)
  .regex(/^[ -~]+$/u);

declare const minted: unique symbol;

type GhCallShape =
  | { kind: "version" }
  | { kind: "authStatus" }
  | { kind: "get"; path: ApiPath; accept: GitHubMedia; etag: string | null; allowEscapes: boolean }
  | {
      kind: "graphql";
      document: GraphqlDocument;
      variables: Readonly<Record<string, unknown>>;
    };

export type GhCall = GhCallShape & { readonly [minted]: true };

function mint(shape: GhCallShape): GhCall {
  return shape as GhCall;
}

export const GH_VERSION: GhCall = mint({ kind: "version" });
export const GH_AUTH_STATUS: GhCall = mint({ kind: "authStatus" });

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
        // Body on stdin only: -F reads a file for any value starting with @.
        "--input",
        "-",
        "graphql",
      ];
  }
}

export function ghStdin(call: GhCall): string | null {
  return call.kind === "graphql"
    ? JSON.stringify({ query: call.document, variables: call.variables })
    : null;
}

export type GhRefusal =
  | "url"
  | "method"
  | "header"
  | "authorization"
  | "media"
  | "body"
  | "document";

export type GhCallResult = { ok: true; call: GhCall } | { ok: false; refused: GhRefusal };

const KNOWN_HEADERS = new Set([
  "accept",
  "user-agent",
  "x-github-api-version",
  "content-type",
  "if-none-match",
]);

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

function headerRefusal(headers: Headers): GhRefusal | null {
  if (headers.has("authorization")) {
    return "authorization";
  }
  for (const name of headers.keys()) {
    if (!KNOWN_HEADERS.has(name)) {
      return "header";
    }
  }
  return null;
}

function getCall(url: URL, init: RequestInit, headers: Headers, version: GhVersion): GhCallResult {
  const path = ApiPath.safeParse(`${url.pathname}${url.search}`);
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
      // gh >= 2.97.0 refuses an escape byte in a diff on a pipe without --allow-escape-sequences; older ones refuse the flag.
      allowEscapes: accept === "diff" && versionAtLeast(version, GH_ESCAPES_VERSION),
    }),
  };
}

function graphqlCall(url: URL, init: RequestInit): GhCallResult {
  if (url.pathname !== "/graphql" || url.search !== "") {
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
  const refused = headerRefusal(headers);
  if (refused !== null) {
    return { ok: false, refused };
  }
  switch (init.method) {
    case "GET":
      return getCall(parsed, init, headers, version);
    case "POST":
      return graphqlCall(parsed, init);
    default:
      return { ok: false, refused: "method" };
  }
}

const HEAD_MAX_BYTES = 64 * 1024;

const STATUS_LINE = /^HTTP\/(?:1\.[01]|2(?:\.0)?) ([2-5]\d\d)(?: .*)?$/u;

const LF = 0x0a;
const CR = 0x0d;

export type ParsedHead = { status: number; headers: Headers; rest: Uint8Array };

export type IncludeRead =
  | { kind: "head"; head: ParsedHead }
  | { kind: "more" }
  | { kind: "malformed" };

function byteString(bytes: Uint8Array): string {
  let text = "";
  for (const byte of bytes) {
    text += String.fromCodePoint(byte);
  }
  return text;
}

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

// --include: status line ends \n, headers end \r\n; gh exits 1 for any status above 299, so the exit code says nothing.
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
