import * as z from "zod";
import { errorMessage } from "./errors";
import { CommitSha, type GitFailure, ReviewRef, RepoInfo, RepoPath } from "./git";
import { PullRequest } from "./pull-request";
import { ReviewLeftOut } from "./review-left-out";

export const ReviewSide = z.enum(["deletions", "additions"]);
export type ReviewSide = z.infer<typeof ReviewSide>;

const LineNumber = z.number().int().positive();

export type LineSpan = { startLine: number; endLine: number };

const rangeIsAscending = (range: LineSpan): boolean => range.endLine >= range.startLine;
const ASCENDING_RANGE_RULE = "endLine must be greater than or equal to startLine";
const rangeError = { error: ASCENDING_RANGE_RULE, path: ["endLine"] };

const anchorDescription = `An anchor: file + side + line range. ${ASCENDING_RANGE_RULE}.`;

// Plain z.object, not strict: builds ≤0.6.0 open newer artifacts by dropping unknown keys.
export const ReviewAnchor = z
  .object({
    file: z.string().min(1),
    side: ReviewSide,
    startLine: LineNumber,
    endLine: LineNumber,
  })
  .refine(rangeIsAscending, rangeError)
  .meta({ description: anchorDescription });
export type ReviewAnchor = z.infer<typeof ReviewAnchor>;

export type AnchorSpan = LineSpan & { file: string; side: ReviewSide };

export const CommentSeverity = z.enum(["blocking", "important", "minor"]);
export type CommentSeverity = z.infer<typeof CommentSeverity>;

const MAX_TAG_LENGTH = 24;

export const RESERVED_TAGS = ["pre-existing", "decision", "question"] as const;
export type ReservedTag = (typeof RESERVED_TAGS)[number];

export function reservedTag(tag: string | undefined): ReservedTag | null {
  if (tag === undefined) {
    return null;
  }
  const normalized = tag.trim().toLowerCase();
  return RESERVED_TAGS.find((reserved) => reserved === normalized) ?? null;
}

export const ReviewComment = ReviewAnchor.extend({
  body: z.string().min(1),
  tag: z
    .string()
    .min(1)
    .max(MAX_TAG_LENGTH)
    .optional()
    .meta({
      description: `A short free-form label, at most ${MAX_TAG_LENGTH} characters, shown as a pill beside the comment. The app knows ${RESERVED_TAGS.join(", ")}; any other value is printed as written.`,
    }),
  severity: CommentSeverity.optional().meta({
    description:
      "How much this finding should block, if your review already ranks findings: blocking (must be resolved before merge), important (should be addressed), minor (worth knowing, not worth blocking). Leave it unset rather than guessing; unset is not minor.",
  }),
  evidence: z.string().min(1).optional().meta({
    description:
      "Proof the comment's card cannot show — the verbatim output of something run, or lines from outside the diff headed by their path:line — as markdown, rendered folded under the body. Never the diff's own lines or the body's reasoning quoted back. File references in it are not links.",
  }),
  postable: z.string().min(1).optional().meta({
    description:
      "The comment as it should be posted to the change's author on the code host: self-contained markdown that never refers to the agent, the review, the evidence or the tour. The app shows it apart from `body` and copies or posts exactly it.",
  }),
}).meta({
  description: `${anchorDescription} \`body\` says why, never what, and is markdown (CommonMark + GFM).`,
});
export type ReviewComment = z.infer<typeof ReviewComment>;

export type CommentProse = "body" | "postable";

export const Comment = ReviewComment.extend({ id: z.uuid() });
export type Comment = z.infer<typeof Comment>;

const MAX_NOTE_LENGTH = 120;

export const ReviewLayerRange = ReviewAnchor.extend({
  note: z
    .string()
    .min(1)
    .max(MAX_NOTE_LENGTH)
    .optional()
    .meta({
      description: `One line, at most ${MAX_NOTE_LENGTH} characters: what this range contributes to its layer, not what changed in it. Shown beside the file's row in the layer's section of the Guide, the page the app draws the overview body and the layers on. When a layer anchors several ranges in one file, only the first note is shown.`,
    }),
});
export type ReviewLayerRange = z.infer<typeof ReviewLayerRange>;

export const ReviewLayerInput = z
  .strictObject({
    label: z.string().min(1),
    summary: z.string().min(1).optional(),
    description: z.string().min(1).optional(),
    ranges: z.array(ReviewLayerRange).default([]),
    skim: z.literal(true).optional().meta({
      description:
        "Marks this layer as the mechanical remainder: lockfiles, generated output, a rename sweep, formatting. The app marks its heading Skim and opens its files folded in the diff; coverage still counts its lines.",
    }),
    // A getter rather than z.lazy so the recursive type stays inferable.
    get children() {
      return z.array(ReviewLayerInput).default([]);
    },
  })
  .meta({
    id: "reviewLayer",
    description:
      "A section of the review. Nest sub-sections in `children`; a layer with no `ranges` of its own is a grouping layer, and must have a descendant that has some.",
  });
export type ReviewLayerInput = z.infer<typeof ReviewLayerInput>;

export type ReviewLayerDraft = z.input<typeof ReviewLayerInput>;

export const ReviewLayer = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  summary: z.string().min(1).optional(),
  description: z.string().min(1).optional(),
  ranges: z.array(ReviewLayerRange),
  parent: z.string().min(1).optional(),
  skim: z.literal(true).optional(),
});
export type ReviewLayer = z.infer<typeof ReviewLayer>;

export type LayerInputEntry = { layer: ReviewLayerInput; ordinal: string; depth: number };

export function walkLayerInputs(layers: readonly ReviewLayerInput[]): LayerInputEntry[] {
  const entries: LayerInputEntry[] = [];
  const visit = (siblings: readonly ReviewLayerInput[], prefix: string, depth: number): void => {
    for (const [index, layer] of siblings.entries()) {
      const ordinal = prefix === "" ? String(index + 1) : `${prefix}.${index + 1}`;
      entries.push({ layer, ordinal, depth });
      visit(layer.children, ordinal, depth + 1);
    }
  };
  visit(layers, "", 1);
  return entries;
}

export const ReviewVerdict = z.enum(["ready", "caution", "blocked"]);
export type ReviewVerdict = z.infer<typeof ReviewVerdict>;

export const MAX_ABOUT_LENGTH = 220;
export const MAX_BECAUSE_LENGTH = 220;

const ONE_LINE = /^[^\r\n]*$/u;

function oneLine(max: number): z.ZodString {
  return z.string().min(1).max(max).regex(ONE_LINE, { error: "one line: it holds a line break" });
}

export const ReviewOverview = z.object({
  title: z.string().min(1),
  body: z.string().min(1),
  verdict: ReviewVerdict.optional().meta({
    description:
      "Whether this should land: `ready` (as it stands), `caution` (landable once the comments are read), `blocked` (something has to change first). Shown as a chip on the review and on the picker row. Its reason goes in `because`.",
  }),
  because: oneLine(MAX_BECAUSE_LENGTH)
    .optional()
    .meta({
      description: `Why the verdict is what it is, in one sentence: one line, at most ${MAX_BECAUSE_LENGTH} characters, inline markdown (code spans, emphasis). Needs \`verdict\`: the gate refuses \`because\` without one. No file reference or tag is read in it, so none is linked or checked.`,
    }),
  about: oneLine(MAX_ABOUT_LENGTH)
    .optional()
    .meta({
      description: `What the change does and why, in one or two sentences: one line, at most ${MAX_ABOUT_LENGTH} characters, inline markdown (code spans, emphasis). No file reference or tag is read in it, so none is linked or checked.`,
    }),
});
export type ReviewOverview = z.infer<typeof ReviewOverview>;

export const ReviewArtifact = z.strictObject({
  repo: RepoPath,
  base: ReviewRef,
  head: ReviewRef,
  reviewedHead: CommitSha.optional().meta({
    description:
      "The full commit sha `head` resolved to at emit time — provenance, so the app can tell a reader their branch has moved on since the review was written. `rvw emit` fills this in; do not write it by hand.",
  }),
  pr: PullRequest.optional().meta({
    description:
      'The pull request this review is of: `{ host: "github.com", owner, repo, number }`. The app uses it to link comments to the pull request\'s lines. `rvw emit` fills this in from `--pr`; do not write it by hand.',
  }),
  patch: z.string().min(1).optional(),
  overview: ReviewOverview.optional(),
  comments: z.array(ReviewComment).default([]),
  layers: z
    .array(ReviewLayerInput)
    .meta({
      description:
        "The reading order the review is toured in — the diff cut into ordered chapters. Optional in shape only: write layers unless the review was asked for as comments alone.",
    })
    .default([]),
});
export type ReviewArtifact = z.infer<typeof ReviewArtifact>;

export type ReviewArtifactDraft = z.input<typeof ReviewArtifact>;

export const ReviewDiff = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("frozenPatch"), patch: z.string().min(1) }),
  z.object({ kind: z.literal("refs"), base: ReviewRef, head: ReviewRef }),
]);
export type ReviewDiff = z.infer<typeof ReviewDiff>;

export type ReviewSourceCheck =
  | { kind: "repoMissing"; failure: GitFailure }
  | { kind: "refsMissing"; repo: RepoInfo; missing: ReviewRef[] }
  | { kind: "patchDiffers"; repo: RepoInfo }
  | { kind: "live"; repo: RepoInfo };

export type ReviewPinFailure =
  | { code: "repoUnavailable"; reason: GitFailure }
  | { code: "refsUnavailable"; missing: ReviewRef[] };

export type ReviewPin =
  | { ok: true; repo: RepoInfo; reviewDiff: ReviewDiff }
  | { ok: false; failure: ReviewPinFailure };

export function pinReview(review: ReviewOrigin, check: ReviewSourceCheck): ReviewPin {
  const refs: ReviewDiff = { kind: "refs", base: review.base, head: review.head };
  const frozen: ReviewDiff | null =
    review.patch !== null && review.patch.length > 0
      ? { kind: "frozenPatch", patch: review.patch }
      : null;
  switch (check.kind) {
    case "live":
      return { ok: true, repo: check.repo, reviewDiff: refs };
    case "patchDiffers":
      return { ok: true, repo: check.repo, reviewDiff: frozen ?? refs };
    case "refsMissing":
      return frozen === null
        ? { ok: false, failure: { code: "refsUnavailable", missing: check.missing } }
        : { ok: true, repo: check.repo, reviewDiff: frozen };
    case "repoMissing":
      return frozen === null
        ? { ok: false, failure: { code: "repoUnavailable", reason: check.failure } }
        : { ok: true, repo: review.repo, reviewDiff: frozen };
  }
}

export type ImportedReview = {
  repo: RepoInfo;
  base: ReviewRef;
  head: ReviewRef;
  patch: string | null;
  reviewedHead: CommitSha | null;
  pr: PullRequest | null;
  overview: ReviewOverview | null;
  comments: Comment[];
  layers: ReviewLayer[];
  leftOut?: ReviewLeftOut;
  digest?: ReviewDigest;
};

export const ReviewDigest = z.enum(["matches", "differs", "absent"]);
export type ReviewDigest = z.infer<typeof ReviewDigest>;

export const ReviewOrigin = z.object({
  repo: RepoInfo,
  base: ReviewRef,
  head: ReviewRef,
  patch: z.string().nullable(),
  reviewedHead: CommitSha.nullable().default(null),
  pr: PullRequest.nullable().default(null),
  leftOut: ReviewLeftOut.optional(),
  digest: ReviewDigest.optional(),
});
export type ReviewOrigin = z.infer<typeof ReviewOrigin>;

export function reviewOriginFor(
  review: ImportedReview,
  worktreePullRequest: PullRequest | null,
): ReviewOrigin {
  return {
    repo: review.repo,
    base: review.base,
    head: review.head,
    patch: review.patch,
    reviewedHead: review.reviewedHead,
    pr: review.pr ?? worktreePullRequest,
    ...(review.leftOut === undefined ? {} : { leftOut: review.leftOut }),
    ...(review.digest === undefined ? {} : { digest: review.digest }),
  };
}

export type ReviewStamp = {
  newId: () => string;
};

export function repoDisplayName(path: string): string {
  const segments = path.split("/").filter((segment) => segment.length > 0);
  return segments.at(-1) ?? path;
}

export function flattenLayers(
  inputs: readonly ReviewLayerInput[],
  stamp: ReviewStamp,
): ReviewLayer[] {
  const layers: ReviewLayer[] = [];
  const visit = (input: ReviewLayerInput, parent: string | undefined): void => {
    const id = stamp.newId();
    layers.push({
      id,
      label: input.label,
      ...(input.summary === undefined ? {} : { summary: input.summary }),
      ...(input.description === undefined ? {} : { description: input.description }),
      ranges: input.ranges,
      ...(parent === undefined ? {} : { parent }),
      ...(input.skim === undefined ? {} : { skim: input.skim }),
    });
    for (const child of input.children) {
      visit(child, id);
    }
  };
  for (const input of inputs) {
    visit(input, undefined);
  }
  return layers;
}

export type ParsedArtifactBytes =
  | { ok: true; artifact: ReviewArtifact }
  | { ok: false; issues: z.core.$ZodIssue[] };

export const ARTIFACT_JSON_FORMAT = "json";

export function parseArtifactBytes(bytes: string): ParsedArtifactBytes {
  const parsedJson = parseJsonDocument(bytes);
  if (!parsedJson.ok) {
    return parsedJson;
  }
  const parsed = ReviewArtifact.safeParse(parsedJson.document);
  return parsed.success
    ? { ok: true, artifact: parsed.data }
    : { ok: false, issues: parsed.error.issues };
}

type ParsedJson = { ok: true; document: unknown } | { ok: false; issues: z.core.$ZodIssue[] };

const MAX_DOCUMENT_DEPTH = 100;

const TOO_DEEP_MESSAGE = `The file nests more than ${MAX_DOCUMENT_DEPTH} levels deep, and no review does.`;

// A loop, not recursion: this check is what keeps a deep document away from the recursive parses.
function nestsDeeperThan(document: unknown, limit: number): boolean {
  const pending: { value: unknown; depth: number }[] = [{ value: document, depth: 0 }];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    const { value, depth } = next;
    if (typeof value !== "object" || value === null) {
      continue;
    }
    if (depth === limit) {
      return true;
    }
    for (const item of Object.values(value)) {
      pending.push({ value: item, depth: depth + 1 });
    }
  }
  return false;
}

export function parseJsonDocument(bytes: string): ParsedJson {
  const parsed = parseJsonText(bytes);
  if (parsed.ok && nestsDeeperThan(parsed.document, MAX_DOCUMENT_DEPTH)) {
    return { ok: false, issues: [{ code: "custom", path: [], message: TOO_DEEP_MESSAGE }] };
  }
  return parsed;
}

function parseJsonText(bytes: string): ParsedJson {
  try {
    return { ok: true, document: JSON.parse(bytes) };
  } catch (error) {
    return {
      ok: false,
      issues: [
        {
          code: "invalid_format",
          format: ARTIFACT_JSON_FORMAT,
          path: [],
          // No input field: it would carry the whole (up to 32 MiB) document into every caller's issue.
          message: errorMessage(error),
        },
      ],
    };
  }
}

// JSON.parse messages quote the input (V8 ~10 chars, JavaScriptCore 200+), so the reason is capped.
const MAX_REASON_LENGTH = 200;

export function firstIssueReason(issues: readonly z.core.$ZodIssue[]): string {
  const issue = issues[0];
  if (issue === undefined) {
    return "The file is not a valid review.";
  }
  const path = z.core.toDotPath(issue.path);
  const reason = path === "" ? issue.message : `${path} — ${issue.message}`;
  return reason.length > MAX_REASON_LENGTH ? `${reason.slice(0, MAX_REASON_LENGTH)}…` : reason;
}

export type ImportFacts = { leftOut: ReviewLeftOut | null; digest: ReviewDigest | null };

export function importArtifact(
  artifact: ReviewArtifact,
  facts: ImportFacts,
  stamp: ReviewStamp,
): ImportedReview {
  const comments: Comment[] = artifact.comments.map((comment) => ({
    ...comment,
    id: stamp.newId(),
  }));
  return {
    repo: { path: artifact.repo, name: repoDisplayName(artifact.repo) },
    base: artifact.base,
    head: artifact.head,
    patch: artifact.patch ?? null,
    reviewedHead: artifact.reviewedHead ?? null,
    pr: artifact.pr ?? null,
    overview: artifact.overview ?? null,
    comments,
    layers: flattenLayers(artifact.layers, stamp),
    ...(facts.leftOut === null ? {} : { leftOut: facts.leftOut }),
    ...(facts.digest === null ? {} : { digest: facts.digest }),
  };
}
