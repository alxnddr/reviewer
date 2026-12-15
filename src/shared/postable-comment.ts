import {
  parseMarkdown,
  placedReferences,
  type PlacedReference,
  type ReferenceSpan,
} from "./markdown";
import type { ReviewComment } from "./review";
import type { CommitSha } from "./git";
import type { PatchFile } from "./diff/patch";
import type { PullRequest } from "./pull-request";

export type PostableReferences =
  | { kind: "inline" }
  | {
      kind: "github";
      owner: string;
      repo: string;
      sha: string;
      absentAtHead: ReadonlySet<string>;
    };

export type PostableOptions = {
  includeEvidence: boolean;
  references: PostableReferences;
};

export function hasPostable(
  comment: Pick<ReviewComment, "postable">,
): comment is { postable: string } {
  return comment.postable !== undefined && comment.postable.trim() !== "";
}

export function postableComment(comment: ReviewComment, options: PostableOptions): string | null {
  if (!hasPostable(comment)) {
    return null;
  }
  const text = rewriteReferences(comment.postable, options.references);
  const evidence = comment.evidence;
  if (!options.includeEvidence || evidence === undefined || evidence.trim() === "") {
    return text;
  }
  const receipts = closeOpenFence(rewriteReferences(evidence, options.references));
  return `${closeOpenFence(text)}\n\n<details>\n<summary>Evidence</summary>\n\n${receipts}\n\n</details>\n`;
}

const FENCE_OPEN = /^ {0,3}(?<fence>`{3,}|~{3,})/u;

function closeOpenFence(text: string): string {
  const last = parseMarkdown(text).children.at(-1);
  if (last?.type !== "code" || last.position?.end.offset === undefined) {
    return text;
  }
  const lines = text.slice(last.position.start.offset, last.position.end.offset).split("\n");
  const fence = FENCE_OPEN.exec(lines[0] ?? "")?.groups?.["fence"];
  if (fence === undefined || (lines.length > 1 && closesFence(lines.at(-1) ?? "", fence))) {
    return text;
  }
  return `${text}${text.endsWith("\n") ? "" : "\n"}${fence}`;
}

function closesFence(line: string, fence: string): boolean {
  const run = line.replace(/^ {0,3}/u, "").replace(/[ \t\r]+$/u, "");
  return run.length >= fence.length && [...run].every((character) => character === fence[0]);
}

function rewriteReferences(text: string, references: PostableReferences): string {
  let rewritten = text;
  for (const reference of placedReferences(text).toReversed()) {
    rewritten =
      rewritten.slice(0, reference.start) +
      referenceText(reference, references) +
      rewritten.slice(reference.end);
  }
  return rewritten;
}

function referenceText(reference: PlacedReference, references: PostableReferences): string {
  switch (references.kind) {
    case "inline":
      return inlineReference(reference);
    case "github":
      return reference.span?.side === "deletions" || references.absentAtHead.has(reference.path)
        ? inlineReference(reference)
        : githubReference(reference, references);
  }
}

function inlineReference(reference: PlacedReference): string {
  const location = locationText(reference.path, reference.span);
  const code = codeSpan(location);
  const old = reference.span?.side === "deletions";
  const label = reference.label.trim();
  if (label === "" || label === reference.path || label === location) {
    return old ? `${code} (before this change)` : code;
  }
  return old
    ? `${reference.labelSource} (${code}, before this change)`
    : `${reference.labelSource} (${code})`;
}

function githubReference(
  reference: PlacedReference,
  github: Extract<PostableReferences, { kind: "github" }>,
): string {
  const path = reference.path
    .split("/")
    .map((segment) => urlSegment(segment))
    .join("/");
  const lines = reference.span === null ? "" : lineFragment(reference.span);
  const url = `https://github.com/${urlSegment(github.owner)}/${urlSegment(github.repo)}/blob/${urlSegment(github.sha)}/${path}${lines}`;
  const label =
    reference.labelSource === ""
      ? codeSpan(locationText(reference.path, reference.span))
      : reference.labelSource;
  const title =
    reference.title === null ? "" : ` "${reference.title.replaceAll(/["\\]/gu, "\\$&")}"`;
  return `[${label}](${url}${title})`;
}

function lineFragment(span: ReferenceSpan): string {
  return span.startLine === span.endLine
    ? `#L${span.startLine}`
    : `#L${span.startLine}-L${span.endLine}`;
}

function locationText(path: string, span: ReferenceSpan | null): string {
  if (span === null) {
    return path;
  }
  return span.startLine === span.endLine
    ? `${path}:${span.startLine}`
    : `${path}:${span.startLine}-${span.endLine}`;
}

function urlSegment(segment: string): string {
  return encodeURIComponent(segment).replaceAll("(", "%28").replaceAll(")", "%29");
}

export function codeSpan(text: string): string {
  const longest = Math.max(0, ...(text.match(/`+/gu) ?? []).map((run) => run.length));
  const fence = "`".repeat(longest + 1);
  const pad = text.startsWith("`") || text.endsWith("`") ? " " : "";
  return `${fence}${pad}${text}${pad}${fence}`;
}

export function absentAtHead(files: readonly PatchFile[]): ReadonlySet<string> {
  const absent = new Set<string>();
  for (const file of files) {
    if (file.status === "deleted") {
      absent.add(file.path);
    }
    if (file.previousPath !== null) {
      absent.add(file.previousPath);
    }
  }
  return absent;
}

export function postableReferencesFor(
  pr: PullRequest | null,
  reviewedHead: CommitSha | null,
  reviewedFiles: readonly PatchFile[] | null,
): PostableReferences {
  if (pr === null || reviewedHead === null || reviewedFiles === null) {
    return { kind: "inline" };
  }
  switch (pr.host) {
    case "github.com":
      return {
        kind: "github",
        owner: pr.owner,
        repo: pr.repo,
        sha: reviewedHead,
        absentAtHead: absentAtHead(reviewedFiles),
      };
  }
}
