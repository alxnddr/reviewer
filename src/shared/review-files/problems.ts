import { MAX_LAYER_DEPTH } from "../layers";

export type LineColumn = { line: number; column: number };

export type FileLocation = LineColumn & { file: string };

export type TextField = "body" | "evidence" | "postable" | "overview body" | "patch";

export type ReviewFileProblemKind =
  | { kind: "unknownFile" }
  | { kind: "unknownKey"; key: string }
  | { kind: "orphanSibling"; finding: string }
  | { kind: "emptyText"; field: TextField }
  | { kind: "carriageReturn" }
  | { kind: "byteOrderMark" }
  | { kind: "notUtf8" }
  | { kind: "frontMatterMissing" }
  | { kind: "frontMatterUnclosed" }
  | { kind: "frontMatterInvalid"; reason: string }
  | { kind: "frontMatterNotMap" }
  | { kind: "frontMatterComment" }
  | { kind: "frontMatterAlias" }
  | { kind: "frontMatterTag"; tag: string }
  | { kind: "frontMatterDocument" }
  | { kind: "duplicateKey"; key: string }
  | { kind: "valueNotText"; key: string }
  | { kind: "rangesItemMapping" }
  | { kind: "missingKey"; key: string }
  | { kind: "fieldInvalid"; key: string; message: string }
  | { kind: "badPlace"; value: string; lines: "required" | "optional" }
  | { kind: "wholeFileSealed"; value: string }
  | { kind: "tooDeep"; depth: number }
  | { kind: "missingIndex" }
  | { kind: "reviewJsonMissing" }
  | { kind: "reviewJsonInvalid"; reason: string }
  | { kind: "newerFormat"; format: number }
  | { kind: "draftNotSealed" }
  | { kind: "artifactInvalid"; path: string; message: string };

export type ReviewFileProblem = FileLocation & ReviewFileProblemKind;

const MAX_QUOTED = 80;

function quoted(value: string): string {
  const shown = value.length > MAX_QUOTED ? `${value.slice(0, MAX_QUOTED)}…` : value;
  return JSON.stringify(shown);
}

export function describeReviewFileProblem(problem: ReviewFileProblemKind): string {
  switch (problem.kind) {
    case "unknownFile":
      return "is no file a review folder holds: names are review.json, review.md, patch.diff, layers/NNN-slug.md (a folder NNN-slug/ with index.md for a layer with children) and findings/NNN-slug.md with optional .evidence.md and .postable.md beside it";
    case "unknownKey":
      return `${quoted(problem.key)} is no key this file takes`;
    case "orphanSibling":
      return `has no finding beside it: ${problem.finding} is missing`;
    case "emptyText":
      return `holds no ${problem.field}; a file with nothing to say is left out instead`;
    case "carriageReturn":
      return "holds a carriage return; write LF line endings (the text is a comment's identity, so it is refused rather than changed)";
    case "byteOrderMark":
      return "starts with a byte order mark; save it as UTF-8 without one";
    case "notUtf8":
      return "is not UTF-8 text";
    case "frontMatterMissing":
      return "has no front matter: the first line must be exactly ---, then key: value lines, then a line of exactly ---";
    case "frontMatterUnclosed":
      return "front matter is never closed: no line of exactly --- follows the first";
    case "frontMatterInvalid":
      return `front matter is not YAML: ${problem.reason}`;
    case "frontMatterNotMap":
      return "front matter is not key: value lines";
    case "frontMatterComment":
      return "front matter holds a comment, which YAML drops without a word (a # after a space starts one); quote the value if the # is part of it";
    case "frontMatterAlias":
      return "front matter uses a YAML anchor or alias; write each value out";
    case "frontMatterTag":
      return `front matter tags a value (${quoted(problem.tag)}); every value is text, so write it without the tag`;
    case "frontMatterDocument":
      return "front matter holds a YAML document marker, a line starting with --- or ..., which would hide every key after it; delete the line, or end the front matter with a line of exactly ---";
    case "duplicateKey":
      return `${quoted(problem.key)} is set twice`;
    case "valueNotText":
      return `${quoted(problem.key)} must be text, not a list or a mapping`;
    case "rangesItemMapping":
      return "this ranges item reads as a YAML mapping (a note holding ': ' does that); write ranges as a block, `ranges: |`, one item per line";
    case "missingKey":
      return `${quoted(problem.key)} is missing`;
    case "fieldInvalid":
      return `${quoted(problem.key)}: ${problem.message}`;
    case "badPlace":
      return problem.lines === "required"
        ? `${quoted(problem.value)} is not a place; it reads path:12-30, or path:12-30@deletions for the old side`
        : `${quoted(problem.value)} is not a range; it reads path:12-30, path:12-30@deletions, or a whole file's path, then optionally " | " and a note`;
    case "wholeFileSealed":
      return `${quoted(problem.value)} names a whole file, which only a draft may: rvw emit turns it into lines`;
    case "tooDeep":
      return `nests layers ${problem.depth} deep; a review nests at most ${MAX_LAYER_DEPTH}`;
    case "missingIndex":
      return "is a layer folder with no index.md, which holds the layer's own label and ranges";
    case "reviewJsonMissing":
      return "is missing; every review folder has one, written by rvw";
    case "reviewJsonInvalid":
      return `is not a review.json rvw writes: ${problem.reason}`;
    case "newerFormat":
      return `is format ${problem.format}, made by a newer Reviewer; update Reviewer to read it`;
    case "draftNotSealed":
      return "is a draft (it pins refs and has no reviewedHead); run rvw emit to make it a review";
    case "artifactInvalid":
      return `${problem.path}: ${problem.message}`;
  }
}

export type ReadMode = "strict" | "tolerant";
