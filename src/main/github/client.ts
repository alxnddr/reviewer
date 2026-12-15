import type * as z from "zod";
import type { GitHubFailure, GitHubResult } from "../../shared/github-ipc";
import { isGraphqlDocument, type GraphqlDocument } from "./graphql-documents";

export const GITHUB_API_ORIGIN = "https://api.github.com";
const GITHUB_API_HOST = "api.github.com";

// GitHub answers 410 for a retired API version, which reads as badResponse.
export const GITHUB_API_VERSION = "2026-03-10";

const DEFAULT_TIMEOUT_MS = 15_000;
const MAX_REDIRECTS = 3;
const UNSPECIFIED_RESET_MS = 60_000;
const MAX_RESET_MS = 60 * 60 * 1000;
const ETAG_MAX_ENTRIES = 32;
const ETAG_MAX_BODY_BYTES = 1024 * 1024;

export type GitHubTransport = (url: string, init: RequestInit) => Promise<Response>;

export type GitHubAuth = { kind: "gh"; login: string };

export type AuthScope = `gh:${string}`;

export function authScope(auth: GitHubAuth): AuthScope {
  return `gh:${auth.login.toLowerCase()}`;
}

export type RateLimitResource = "core" | "search" | "graphql";

export type GitHubMedia = "json" | "diff";

export const GITHUB_ACCEPT: Readonly<Record<GitHubMedia, string>> = {
  json: "application/vnd.github+json",
  diff: "application/vnd.github.diff",
};

export type GitHubCall = {
  path: string;
  query?: Readonly<Record<string, string>>;
  media: GitHubMedia;
  auth: GitHubAuth;
  resource: RateLimitResource;
  maxBytes: number;
};

type Request = GitHubCall & {
  graphql?: { document: GraphqlDocument; variables: Readonly<Record<string, unknown>> };
};

const GRAPHQL_PATH = "/graphql";
const GRAPHQL_MAX_BYTES = 2 * 1024 * 1024;

export type GitHubClient = {
  send: (call: GitHubCall) => Promise<GitHubResult<string>>;
  graphql: (
    auth: GitHubAuth,
    document: GraphqlDocument,
    variables: Readonly<Record<string, unknown>>,
  ) => Promise<GitHubResult<string>>;
};

export type GitHubClientOptions = {
  transport: GitHubTransport;
  userAgent: string;
  timeoutMs?: number;
  now?: () => number;
};

export function apiPath(...segments: readonly (string | number)[]): string {
  return segments.map((segment) => `/${encodeURIComponent(String(segment))}`).join("");
}

export function isAllowedUrl(url: URL): boolean {
  return (
    url.protocol === "https:" &&
    url.hostname === GITHUB_API_HOST &&
    url.port === "" &&
    url.username === "" &&
    url.password === ""
  );
}

export function apiUrl(path: string, query?: Readonly<Record<string, string>>): URL | null {
  if (!path.startsWith("/") || path.startsWith("//")) {
    return null;
  }
  // The URL parser resolves . and .., turns \ into / and splits at ? and #; any of those would send the request elsewhere.
  const url = new URL(path, GITHUB_API_ORIGIN);
  if (url.pathname !== path || url.search !== "" || url.hash !== "") {
    return null;
  }
  for (const [key, value] of Object.entries(query ?? {})) {
    url.searchParams.set(key, value);
  }
  return isAllowedUrl(url) ? url : null;
}

const fail = (failure: GitHubFailure): { ok: false; failure: GitHubFailure } => ({
  ok: false,
  failure,
});

function isRedirect(status: number): boolean {
  return status === 301 || status === 302 || status === 303 || status === 307 || status === 308;
}

function redirectTarget(response: Response, from: URL): URL | null {
  const location = response.headers.get("location");
  if (location === null) {
    return null;
  }
  try {
    const target = new URL(location, from);
    return isAllowedUrl(target) ? target : null;
  } catch {
    return null;
  }
}

function numericHeader(response: Response, name: string): number | null {
  const raw = response.headers.get(name);
  if (raw === null || raw.trim() === "") {
    return null;
  }
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? value : null;
}

export function resetAtFrom(response: Response, now: number): number {
  const clamp = (at: number): number =>
    Number.isFinite(at) ? Math.round(Math.min(Math.max(at, now), now + MAX_RESET_MS)) : now;
  const retryAfter = numericHeader(response, "retry-after");
  if (response.headers.get("x-ratelimit-remaining")?.trim() !== "0" && retryAfter !== null) {
    return clamp(now + retryAfter * 1000);
  }
  const reset = numericHeader(response, "x-ratelimit-reset");
  if (reset === null) {
    return clamp(now + (retryAfter === null ? UNSPECIFIED_RESET_MS : retryAfter * 1000));
  }
  // x-ratelimit-reset is on GitHub's clock; read against its Date header it is a duration that survives a wrong local clock.
  const served = Date.parse(response.headers.get("date") ?? "");
  const at = Number.isNaN(served) ? reset * 1000 : now + (reset * 1000 - served);
  return at <= now ? clamp(now + UNSPECIFIED_RESET_MS) : clamp(at);
}

export function failureForStatus(response: Response, now: number): GitHubFailure {
  const status = response.status;
  switch (status) {
    case 401:
      return { code: "unauthorized" };
    case 403:
    case 429: {
      const limited =
        status === 429 ||
        response.headers.get("x-ratelimit-remaining")?.trim() === "0" ||
        numericHeader(response, "retry-after") !== null;
      return limited
        ? { code: "rateLimited", resetAt: resetAtFrom(response, now) }
        : { code: "forbidden" };
    }
    case 404:
      return { code: "notFound" };
    // A 406 here is GitHub declining to render a diff past its size limits.
    case 406:
      return { code: "tooLarge" };
    case 422:
      return { code: "unprocessable" };
    default:
      return status >= 500 && status <= 599
        ? { code: "unavailable", status }
        : { code: "badResponse", status };
  }
}

function mediaMatches(response: Response, media: GitHubMedia): boolean {
  const type = (response.headers.get("content-type") ?? "").toLowerCase();
  switch (media) {
    case "json":
      return type.includes("json");
    case "diff":
      return type.includes("diff") || type.startsWith("text/plain");
  }
}

type BodyRead =
  | { ok: true; text: string }
  | { ok: false; reason: "tooLarge" | "aborted" | "failed" };

async function readCapped(
  response: Response,
  maxBytes: number,
  signal: AbortSignal,
): Promise<BodyRead> {
  const declared = numericHeader(response, "content-length");
  if (declared !== null && declared > maxBytes) {
    await discard(response);
    return { ok: false, reason: "tooLarge" };
  }
  if (response.body === null) {
    return { ok: true, text: "" };
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        return { ok: false, reason: "tooLarge" };
      }
      chunks.push(value);
    }
  } catch {
    return { ok: false, reason: signal.aborted ? "aborted" : "failed" };
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { ok: true, text: new TextDecoder("utf-8").decode(bytes) };
}

async function discard(response: Response): Promise<void> {
  await response.body?.cancel().catch(() => {});
}

type EtagEntry = { etag: string; body: string };

function createEtagCache(): {
  get: (key: string) => EtagEntry | undefined;
  set: (key: string, entry: EtagEntry) => void;
} {
  const entries = new Map<string, EtagEntry>();
  return {
    get: (key) => {
      const entry = entries.get(key);
      if (entry !== undefined) {
        entries.delete(key);
        entries.set(key, entry);
      }
      return entry;
    },
    set: (key, entry) => {
      // Counted in UTF-16 units: a memory bound, not an exact byte count.
      if (entry.body.length > ETAG_MAX_BODY_BYTES) {
        entries.delete(key);
        return;
      }
      entries.delete(key);
      entries.set(key, entry);
      for (const oldest of entries.keys()) {
        if (entries.size <= ETAG_MAX_ENTRIES) {
          break;
        }
        entries.delete(oldest);
      }
    },
  };
}

export function createGitHubClient(options: GitHubClientOptions): GitHubClient {
  const { userAgent, transport } = options;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const now = options.now ?? Date.now;
  const shutUntil = new Map<string, number>();
  const rateLimitKey = (call: GitHubCall): string => `${authScope(call.auth)}:${call.resource}`;
  const etags = createEtagCache();
  const etagKey = (call: GitHubCall, url: URL): string =>
    `${authScope(call.auth)}|${call.media}|${url.href}`;

  const requestInit = (
    call: Request,
    signal: AbortSignal,
    cached: EtagEntry | undefined,
  ): RequestInit => {
    const headers: Record<string, string> = {
      Accept: GITHUB_ACCEPT[call.media],
      "User-Agent": userAgent,
      "X-GitHub-Api-Version": GITHUB_API_VERSION,
    };
    const post = call.graphql !== undefined;
    if (post) {
      headers["Content-Type"] = "application/json";
    }
    if (cached !== undefined) {
      headers["If-None-Match"] = cached.etag;
    }
    return {
      method: post ? "POST" : "GET",
      headers,
      ...(call.graphql === undefined
        ? {}
        : {
            body: JSON.stringify({
              query: call.graphql.document,
              variables: call.graphql.variables,
            }),
          }),
      redirect: "manual",
      credentials: "omit",
      cache: "no-store",
      signal,
    };
  };

  const exchange = async (
    call: Request,
    start: URL,
    signal: AbortSignal,
  ): Promise<GitHubResult<string>> => {
    let url = start;
    for (let hop = 0; ; hop += 1) {
      const post = call.graphql !== undefined;
      const key = etagKey(call, url);
      const cached = post ? undefined : etags.get(key);
      let response: Response;
      try {
        response = await transport(url.href, requestInit(call, signal, cached));
      } catch {
        return fail(signal.aborted ? { code: "timeout" } : { code: "network" });
      }
      if (isRedirect(response.status)) {
        await discard(response);
        const next = post ? null : redirectTarget(response, url);
        if (next === null || hop >= MAX_REDIRECTS) {
          return fail({ code: "badResponse", status: response.status });
        }
        url = next;
        continue;
      }
      if (response.status === 304 && cached !== undefined) {
        await discard(response);
        return { ok: true, value: cached.body };
      }
      if (response.status < 200 || response.status > 299) {
        await discard(response);
        const failure = failureForStatus(response, now());
        if (failure.code === "rateLimited") {
          shutUntil.set(rateLimitKey(call), failure.resetAt);
        }
        return fail(failure);
      }
      // A 2xx JSON error document would parse as an empty diff and put every comment outside it.
      if (!mediaMatches(response, call.media)) {
        await discard(response);
        return fail({ code: "badResponse", status: null });
      }
      const body = await readCapped(response, call.maxBytes, signal);
      if (body.ok) {
        const etag = response.headers.get("etag");
        if (!post && etag !== null) {
          etags.set(key, { etag, body: body.text });
        }
        return { ok: true, value: body.text };
      }
      switch (body.reason) {
        case "tooLarge":
          return fail({ code: "tooLarge" });
        case "aborted":
          return fail({ code: "timeout" });
        case "failed":
          return fail({ code: "network" });
      }
    }
  };

  const run = async (call: Request): Promise<GitHubResult<string>> => {
    const opensAt = shutUntil.get(rateLimitKey(call));
    if (opensAt !== undefined) {
      if (now() < opensAt) {
        return fail({ code: "rateLimited", resetAt: opensAt });
      }
      shutUntil.delete(rateLimitKey(call));
    }
    const url = apiUrl(call.path, call.query);
    if (url === null) {
      return fail({ code: "badResponse", status: null });
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await exchange(call, url, controller.signal);
    } finally {
      clearTimeout(timer);
      controller.abort();
    }
  };

  const getOnly = (call: GitHubCall): Request => ({
    path: call.path,
    ...(call.query === undefined ? {} : { query: call.query }),
    media: call.media,
    auth: call.auth,
    resource: call.resource,
    maxBytes: call.maxBytes,
  });

  const graphqlPath = (path: string): boolean =>
    path.toLowerCase().replace(/\/+$/u, "") === GRAPHQL_PATH;

  return {
    send: (call) =>
      graphqlPath(call.path)
        ? Promise.resolve(fail({ code: "badResponse", status: null }))
        : run(getOnly(call)),
    graphql: (auth, document, variables) =>
      // The type holds against every string except one typed any.
      isGraphqlDocument(document)
        ? run({
            path: GRAPHQL_PATH,
            media: "json",
            auth,
            resource: "graphql",
            maxBytes: GRAPHQL_MAX_BYTES,
            graphql: { document, variables },
          })
        : Promise.resolve(fail({ code: "unexpected" })),
  };
}

export async function getJson<T>(
  client: GitHubClient,
  call: Omit<GitHubCall, "media">,
  schema: z.ZodType<T>,
): Promise<GitHubResult<T>> {
  const body = await client.send({ ...call, media: "json" });
  if (!body.ok) {
    return body;
  }
  let raw: unknown;
  try {
    raw = JSON.parse(body.value);
  } catch {
    return fail({ code: "badResponse", status: null });
  }
  const parsed = schema.safeParse(raw);
  return parsed.success
    ? { ok: true, value: parsed.data }
    : fail({ code: "badResponse", status: null });
}
