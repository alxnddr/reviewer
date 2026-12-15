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

function resetAtFrom(response: Response, now: number): number {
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

function failureForStatus(response: Response, now: number): GitHubFailure {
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

type BodyFailure = "tooLarge" | "aborted" | "failed";

type BodyRead = { ok: true; text: string } | { ok: false; reason: BodyFailure };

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

type EtagCache = {
  get: (key: string) => EtagEntry | undefined;
  set: (key: string, entry: EtagEntry) => void;
};

function createEtagCache(): EtagCache {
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

type ClientState = {
  transport: GitHubTransport;
  userAgent: string;
  timeoutMs: number;
  now: () => number;
  shutUntil: Map<string, number>;
  etags: EtagCache;
};

function rateLimitKey(call: GitHubCall): string {
  return `${authScope(call.auth)}:${call.resource}`;
}

function etagKey(call: GitHubCall, url: URL): string {
  return `${authScope(call.auth)}|${call.media}|${url.href}`;
}

function requestInit(
  state: ClientState,
  call: Request,
  signal: AbortSignal,
  cached: EtagEntry | undefined,
): RequestInit {
  const headers: Record<string, string> = {
    Accept: GITHUB_ACCEPT[call.media],
    "User-Agent": state.userAgent,
    "X-GitHub-Api-Version": GITHUB_API_VERSION,
  };
  if (call.graphql !== undefined) {
    headers["Content-Type"] = "application/json";
  }
  if (cached !== undefined) {
    headers["If-None-Match"] = cached.etag;
  }
  if (call.graphql === undefined) {
    return { method: "GET", headers, signal };
  }
  const { document, variables } = call.graphql;
  return { method: "POST", headers, body: JSON.stringify({ query: document, variables }), signal };
}

function bodyFailure(reason: BodyFailure): GitHubFailure {
  switch (reason) {
    case "tooLarge":
      return { code: "tooLarge" };
    case "aborted":
      return { code: "timeout" };
    case "failed":
      return { code: "network" };
  }
}

type Exchange = { call: Request; key: string; cached: EtagEntry | undefined; signal: AbortSignal };

async function answerOf(
  state: ClientState,
  exchange: Exchange,
  response: Response,
): Promise<GitHubResult<string>> {
  const { call, cached } = exchange;
  if (response.status === 304 && cached !== undefined) {
    await discard(response);
    return { ok: true, value: cached.body };
  }
  if (response.status < 200 || response.status > 299) {
    await discard(response);
    const failure = failureForStatus(response, state.now());
    if (failure.code === "rateLimited") {
      state.shutUntil.set(rateLimitKey(call), failure.resetAt);
    }
    return fail(failure);
  }
  // A 2xx JSON error document would parse as an empty diff and put every comment outside it.
  if (!mediaMatches(response, call.media)) {
    await discard(response);
    return fail({ code: "badResponse", status: null });
  }
  const body = await readCapped(response, call.maxBytes, exchange.signal);
  if (!body.ok) {
    return fail(bodyFailure(body.reason));
  }
  const etag = response.headers.get("etag");
  if (call.graphql === undefined && etag !== null) {
    state.etags.set(exchange.key, { etag, body: body.text });
  }
  return { ok: true, value: body.text };
}

async function exchangeAt(
  state: ClientState,
  call: Request,
  start: URL,
  signal: AbortSignal,
): Promise<GitHubResult<string>> {
  const post = call.graphql !== undefined;
  let url = start;
  for (let hop = 0; ; hop += 1) {
    const key = etagKey(call, url);
    const cached = post ? undefined : state.etags.get(key);
    let response: Response;
    try {
      response = await state.transport(url.href, requestInit(state, call, signal, cached));
    } catch {
      return fail(signal.aborted ? { code: "timeout" } : { code: "network" });
    }
    if (!isRedirect(response.status)) {
      return answerOf(state, { call, key, cached, signal }, response);
    }
    await discard(response);
    const next = post ? null : redirectTarget(response, url);
    if (next === null || hop >= MAX_REDIRECTS) {
      return fail({ code: "badResponse", status: response.status });
    }
    url = next;
  }
}

async function run(state: ClientState, call: Request): Promise<GitHubResult<string>> {
  const opensAt = state.shutUntil.get(rateLimitKey(call));
  if (opensAt !== undefined) {
    if (state.now() < opensAt) {
      return fail({ code: "rateLimited", resetAt: opensAt });
    }
    state.shutUntil.delete(rateLimitKey(call));
  }
  const url = apiUrl(call.path, call.query);
  if (url === null) {
    return fail({ code: "badResponse", status: null });
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), state.timeoutMs);
  try {
    return await exchangeAt(state, call, url, controller.signal);
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}

function getOnly(call: GitHubCall): Request {
  return {
    path: call.path,
    ...(call.query === undefined ? {} : { query: call.query }),
    media: call.media,
    auth: call.auth,
    resource: call.resource,
    maxBytes: call.maxBytes,
  };
}

function isGraphqlPath(path: string): boolean {
  return path.toLowerCase().replace(/\/+$/u, "") === GRAPHQL_PATH;
}

export function createGitHubClient(options: GitHubClientOptions): GitHubClient {
  const state: ClientState = {
    transport: options.transport,
    userAgent: options.userAgent,
    timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    now: options.now ?? Date.now,
    shutUntil: new Map(),
    etags: createEtagCache(),
  };
  return {
    send: (call) =>
      isGraphqlPath(call.path)
        ? Promise.resolve(fail({ code: "badResponse", status: null }))
        : run(state, getOnly(call)),
    graphql: (auth, document, variables) =>
      // The type holds against every string except one typed any.
      isGraphqlDocument(document)
        ? run(state, {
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
