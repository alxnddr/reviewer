import * as z from "zod";
import type { GitHubFailure, GitHubResult } from "../../shared/github-ipc";
import { GitHubCommentUrl } from "../../shared/github-posting";
import type { GitHubAuth, GitHubClient } from "./client";
import type { GraphqlDocument } from "./graphql-documents";

const RawErrors = z
  .array(
    z
      .object({
        type: z.string().max(64).optional(),
        path: z
          .array(z.union([z.string().max(128), z.int()]))
          .max(16)
          .optional(),
      })
      .loose(),
  )
  .max(100)
  .optional();

const RawEnvelope = z.object({ data: z.unknown().optional(), errors: RawErrors }).loose();

export type GraphqlError = { type: string; path: readonly (string | number)[] };

export type GraphqlAnswer<T> = { data: T | null; errors: GraphqlError[] };

export function failureForErrors(
  errors: readonly Pick<GraphqlError, "type">[],
  now: number,
): GitHubFailure {
  switch (errors[0]?.type) {
    case "NOT_FOUND":
      return { code: "notFound" };
    case "FORBIDDEN":
    case "INSUFFICIENT_SCOPES":
      return { code: "forbidden" };
    case "RATE_LIMITED":
      return { code: "rateLimited", resetAt: now + 60_000 };
    case "UNPROCESSABLE":
      return { code: "unprocessable" };
    default:
      return { code: "badResponse", status: null };
  }
}

export function errorsAt(
  errors: readonly GraphqlError[],
  path: readonly (string | number)[],
): GraphqlError[] {
  return errors.filter(
    (error) =>
      error.path.length === path.length && error.path.every((part, index) => part === path[index]),
  );
}

export function notFoundAt(
  errors: readonly GraphqlError[],
  path: readonly (string | number)[],
): boolean {
  const here = errorsAt(errors, path);
  return here.length > 0 && here.every((error) => error.type === "NOT_FOUND");
}

export type GraphqlQuery = {
  document: GraphqlDocument;
  variables: Readonly<Record<string, unknown>>;
};

export async function runGraphql<T>(
  client: GitHubClient,
  auth: GitHubAuth,
  query: GraphqlQuery,
  schema: z.ZodType<T>,
): Promise<GitHubResult<GraphqlAnswer<T>>> {
  const body = await client.graphql(auth, query.document, query.variables);
  if (!body.ok) {
    return body;
  }
  let raw: unknown;
  try {
    raw = JSON.parse(body.value);
  } catch {
    return { ok: false, failure: { code: "badResponse", status: null } };
  }
  const envelope = RawEnvelope.safeParse(raw);
  if (!envelope.success) {
    return { ok: false, failure: { code: "badResponse", status: null } };
  }
  const errors = (envelope.data.errors ?? []).map((error) => ({
    type: error.type ?? "",
    path: error.path ?? [],
  }));
  if (envelope.data.data === undefined || envelope.data.data === null) {
    return { ok: true, value: { data: null, errors } };
  }
  const data = schema.safeParse(envelope.data.data);
  return data.success
    ? { ok: true, value: { data: data.data, errors } }
    : { ok: false, failure: { code: "badResponse", status: null } };
}

export function required<T>(answer: GitHubResult<GraphqlAnswer<T>>, now: number): GitHubResult<T> {
  if (!answer.ok) {
    return answer;
  }
  if (answer.value.data === null) {
    return { ok: false, failure: failureForErrors(answer.value.errors, now) };
  }
  return { ok: true, value: answer.value.data };
}

export function commentUrl(raw: string | null | undefined): GitHubCommentUrl | null {
  const parsed = GitHubCommentUrl.safeParse(raw);
  return parsed.success ? parsed.data : null;
}
