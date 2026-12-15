import * as z from "zod";
import { CommitSha, RepoPath, ReviewRef } from "../git";
import { PullRequest } from "../pull-request";
import { parseJsonDocument } from "../review";
import { droppedKeys, withoutUnknownKeys } from "../review-left-out";
import { REVIEW_JSON } from "./names";
import type { ReadMode, ReviewFileProblem } from "./problems";

export const REVIEW_FORMAT = 2;

const Digest = z.string().regex(/^sha256:[0-9a-f]{64}$/u);

const common = {
  format: z.literal(REVIEW_FORMAT),
  repo: RepoPath,
  base: ReviewRef,
  head: ReviewRef,
  pr: PullRequest.optional(),
};

export const DraftReviewJson = z.strictObject({
  ...common,
  pinned: z.strictObject({ base: CommitSha, head: CommitSha }),
});
export type DraftReviewJson = z.infer<typeof DraftReviewJson>;

export const SealedReviewJson = z.strictObject({
  ...common,
  reviewedHead: CommitSha.optional(),
  digest: Digest.optional(),
});
export type SealedReviewJson = z.infer<typeof SealedReviewJson>;

export type ReviewJson = DraftReviewJson | SealedReviewJson;

export function isDraft(json: ReviewJson): json is DraftReviewJson {
  return "pinned" in json;
}

export type ReviewJsonRead =
  | { ok: true; reviewJson: ReviewJson; dropped: string[] }
  | { ok: false; problems: ReviewFileProblem[] };

const AT_TOP = { file: REVIEW_JSON, line: 1, column: 1 } as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function readReviewJson(text: string, mode: ReadMode): ReviewJsonRead {
  const parsedJson = parseJsonDocument(text);
  if (!parsedJson.ok) {
    return invalid(parsedJson.issues[0]?.message ?? "not JSON");
  }
  const document = parsedJson.document;
  if (!isRecord(document)) {
    return invalid("not a JSON object");
  }
  const { format } = document;
  if (typeof format === "number" && Number.isInteger(format) && format > REVIEW_FORMAT) {
    return { ok: false, problems: [{ ...AT_TOP, kind: "newerFormat", format }] };
  }
  const schema = Object.hasOwn(document, "pinned") ? DraftReviewJson : SealedReviewJson;
  const parsed = schema.safeParse(document);
  if (parsed.success) {
    // zod drops an unknown key inside a plain nested object (pr) silently; name it.
    const dropped = droppedKeys(document, parsed.data);
    return mode === "strict" && dropped.length > 0
      ? { ok: false, problems: dropped.map((key) => unknownKey(key)) }
      : { ok: true, reviewJson: parsed.data, dropped };
  }
  const unknown = parsed.error.issues.filter(
    (issue): issue is z.core.$ZodIssueUnrecognizedKeys => issue.code === "unrecognized_keys",
  );
  if (mode === "strict" || unknown.length === 0) {
    const others = parsed.error.issues.filter((issue) => issue.code !== "unrecognized_keys");
    return {
      ok: false,
      problems: [
        ...unknown.flatMap((issue) => issue.keys).map((key) => unknownKey(key)),
        ...others.slice(0, 1).map((issue) => issueProblem(issue)),
      ],
    };
  }
  const kept = withoutUnknownKeys(document, unknown);
  const reparsed = schema.safeParse(kept);
  return reparsed.success
    ? { ok: true, reviewJson: reparsed.data, dropped: droppedKeys(document, reparsed.data) }
    : {
        ok: false,
        problems: reparsed.error.issues.slice(0, 1).map((issue) => issueProblem(issue)),
      };
}

function invalid(reason: string): ReviewJsonRead {
  return { ok: false, problems: [{ ...AT_TOP, kind: "reviewJsonInvalid", reason }] };
}

function unknownKey(key: string): ReviewFileProblem {
  return { ...AT_TOP, kind: "unknownKey", key };
}

function issueProblem(issue: z.core.$ZodIssue): ReviewFileProblem {
  const path = z.core.toDotPath(issue.path);
  const reason = path === "" ? issue.message : `${path} — ${issue.message}`;
  return { ...AT_TOP, kind: "reviewJsonInvalid", reason };
}
