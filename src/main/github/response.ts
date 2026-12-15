import { clamp } from "../../shared/clamp";
import type { GitHubFailure } from "../../shared/github-ipc";
import type { GitHubMedia } from "./client";

const UNSPECIFIED_RESET_MS = 60_000;
const MAX_RESET_MS = 60 * 60 * 1000;

function numericHeader(response: Response, name: string): number | null {
  const raw = response.headers.get(name);
  if (raw === null || raw.trim() === "") {
    return null;
  }
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? value : null;
}

function resetAtFrom(response: Response, now: number): number {
  const bounded = (at: number): number =>
    Number.isFinite(at) ? Math.round(clamp(at, now, now + MAX_RESET_MS)) : now;
  const retryAfter = numericHeader(response, "retry-after");
  if (response.headers.get("x-ratelimit-remaining")?.trim() !== "0" && retryAfter !== null) {
    return bounded(now + retryAfter * 1000);
  }
  const reset = numericHeader(response, "x-ratelimit-reset");
  if (reset === null) {
    return bounded(now + (retryAfter === null ? UNSPECIFIED_RESET_MS : retryAfter * 1000));
  }
  // x-ratelimit-reset is on GitHub's clock; read against its Date header it is a duration that survives a wrong local clock.
  const served = Date.parse(response.headers.get("date") ?? "");
  const at = Number.isNaN(served) ? reset * 1000 : now + (reset * 1000 - served);
  return at <= now ? bounded(now + UNSPECIFIED_RESET_MS) : bounded(at);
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

export function mediaMatches(response: Response, media: GitHubMedia): boolean {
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

export async function readCapped(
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

export async function discard(response: Response): Promise<void> {
  await response.body?.cancel().catch(() => {});
}

export function bodyFailure(reason: BodyFailure): GitHubFailure {
  switch (reason) {
    case "tooLarge":
      return { code: "tooLarge" };
    case "aborted":
      return { code: "timeout" };
    case "failed":
      return { code: "network" };
  }
}
