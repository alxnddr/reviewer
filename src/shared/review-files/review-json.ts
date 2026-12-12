import * as z from "zod";
import { CommitSha, RepoPath, ReviewRef } from "../git";
import { PullRequest } from "../pull-request";
import { parseJsonDocument } from "../review";
import { droppedKeys, withoutUnknownKeys } from "../review-left-out";
import { REVIEW_JSON } from "./names";
import type { ReadMode, ReviewFileProblem } from "./problems";

// `review.json`: the fields of a review that rvw writes and nobody edits. Two forms, told apart by
// whether `pinned` is there:
//
// - A **draft** (`rvw init`): the refs as written, and the commits they resolved to, pinned, so
//   every command in the draft reviews one range even when a fetch moves a branch between `check`
//   and `emit`. `emit` refuses when a ref has moved off its pin.
// - A **sealed** review (`rvw emit`): the refs, the commit `head` was (`reviewedHead`), and the
//   digest of the folder's other files. A review converted from a JSON artifact may lack either,
//   as the artifact may: `reviewedHead` is optional there, and the digest is the node shell's to
//   add, because hashing is not something `shared/` can do.
//
// `format` is 2 (the JSON artifact was 1). A higher integer is a review this build cannot know the
// shape of, and is refused with that sentence rather than read as a broken one; additions within
// a format are new optional keys, which a tolerant read drops and names.

export const REVIEW_FORMAT = 2;

/** `sha256:` and the hex digest of `digestInput` (`digest.ts`). */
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

/** A read `review.json`, with the keys a tolerant read dropped from it. */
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
    // A plain object inside (`pr`) drops an unknown key without an issue; this names it.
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

/** One zod issue as the problem it is: `path — message`, the spelling `importReview`'s banner and
 * the validator use for a JSON field. */
function issueProblem(issue: z.core.$ZodIssue): ReviewFileProblem {
  const path = z.core.toDotPath(issue.path);
  const reason = path === "" ? issue.message : `${path} — ${issue.message}`;
  return { ...AT_TOP, kind: "reviewJsonInvalid", reason };
}
