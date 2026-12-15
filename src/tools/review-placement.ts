import type { AnchorSpan } from "../shared/review";
import { resolveAnchor } from "../shared/diff/anchor";
import { hunkSpan } from "../shared/diff/walk";
import type { PatchFile } from "../shared/diff/patch";
import type { FileReference, ProseReferences, ReferenceSpan } from "../shared/markdown";
import { isHeadPath, type HeadLookup } from "../shared/head-file";
import type {
  HeadMiss,
  PlaceableSpan,
  ProseSite,
  ValidationDeps,
  ValidationProblem,
} from "./review-problems";

export type PatchContext = { byPath: ReadonlyMap<string, PatchFile>; deps: ValidationDeps };

const MAX_NEAREST_HUNKS = 4;

export function spanDistance(anchor: AnchorSpan, span: PlaceableSpan): number {
  return Math.max(0, span.startLine - anchor.endLine, anchor.startLine - span.endLine);
}

export function nearestHunks(file: PatchFile, anchor: AnchorSpan): PlaceableSpan[] {
  return file.fileDiff.hunks
    .map((hunk) => hunkSpan(hunk, anchor.side))
    .filter((span) => span.end >= span.start)
    .map((span) => ({ startLine: span.start, endLine: span.end }))
    .toSorted((a, b) => spanDistance(anchor, a) - spanDistance(anchor, b))
    .slice(0, MAX_NEAREST_HUNKS)
    .toSorted((a, b) => a.startLine - b.startLine);
}

export function pickAnchor(source: AnchorSpan): AnchorSpan {
  return {
    file: source.file,
    side: source.side,
    startLine: source.startLine,
    endLine: source.endLine,
  };
}

export function placesInHunk(file: PatchFile | undefined, anchor: AnchorSpan): boolean {
  return (
    file !== undefined &&
    resolveAnchor(anchor, { kind: "derived", file: file.fileDiff }).status === "placed"
  );
}

export function headMiss(
  lookup: HeadLookup | undefined,
  path: string,
  span: ReferenceSpan | null,
): HeadMiss | undefined {
  if (lookup === undefined) {
    return { why: "noCheckout" };
  }
  if (span?.side === "deletions") {
    return { why: "oldSide" };
  }
  if (!isHeadPath(path)) {
    return { why: "absent" };
  }
  const file = lookup.read(path);
  switch (file.kind) {
    // The shell's failure, not the review's: the shell refuses to go on.
    case "unread":
      return undefined;
    case "absent":
      return { why: "absent" };
    case "binary":
      return span === null ? undefined : { why: "binary" };
    case "tooLarge":
      return { why: "tooLarge", bytes: file.bytes, limit: file.limit };
    case "text":
      return span === null || span.endLine <= file.lines
        ? undefined
        : { why: "beyond", lines: file.lines };
  }
}

function referenceProblem(
  site: ProseSite,
  reference: FileReference,
  { byPath, deps }: PatchContext,
): ValidationProblem | undefined {
  const { label, url, path } = reference;
  const file = byPath.get(path);
  if (file === undefined && deps.head !== undefined) {
    const miss = headMiss(deps.head, path, reference.span);
    return miss === undefined || miss.why === "noCheckout"
      ? undefined
      : { kind: "referenceNotAtHead", site, label, url, path, rev: deps.head.rev, miss };
  }
  if (file === undefined) {
    return { kind: "unresolvedLink", site, label, url, path };
  }
  if (reference.span === null) {
    return undefined;
  }
  const anchor = { file: path, ...reference.span };
  return placesInHunk(file, anchor)
    ? undefined
    : {
        kind: "referenceOutdated",
        site,
        anchor: pickAnchor(anchor),
        nearestHunks: nearestHunks(file, anchor),
      };
}

export function referenceProblems(
  site: ProseSite,
  { references, malformed }: ProseReferences,
  context: PatchContext,
): ValidationProblem[] {
  return [
    ...malformed.map(
      (reference): ValidationProblem => ({
        kind: "malformedReference",
        site,
        label: reference.label,
        url: reference.url,
        why: reference.why,
      }),
    ),
    ...references.flatMap((reference) => referenceProblem(site, reference, context) ?? []),
  ];
}
