import * as z from "zod";
import { assertNever } from "../assert";
import { ReviewArtifact, ReviewComment, ReviewOverview } from "../review";
import { leftOutOf, type ReviewLeftOut } from "../review-left-out";
import { OverviewKeys } from "./keys";
import { classifyPath, PATCH_DIFF, REVIEW_JSON, REVIEW_MD, type ReviewFiles } from "./names";
import type { ReadMode, ReviewFileProblem } from "./problems";
import { readFindings, type FindingFiles } from "./read-findings";
import { readLayers, type FolderLayer, type LayerEntry } from "./read-layers";
import {
  emptyText,
  locate,
  locateKey,
  newReading,
  readMarkdown,
  type FileLocations,
  type Reading,
  type TextLocation,
} from "./reading";
import { isDraft, readReviewJson, type ReviewJson, type SealedReviewJson } from "./review-json";
import { decodeText } from "./text";

type ReviewFilesRead =
  | {
      ok: true;
      reviewJson: ReviewJson;
      overview: ReviewOverview | null;
      layers: FolderLayer[];
      comments: ReviewComment[];
      patch: string | null;
      locations: FileLocations;
      leftOut: ReviewLeftOut | null;
    }
  | { ok: false; problems: readonly ReviewFileProblem[] };

type Sorted = {
  reviewJson: Uint8Array | null;
  reviewMd: Uint8Array | null;
  patch: Uint8Array | null;
  layers: LayerEntry[];
  findings: Map<string, FindingFiles>;
};

export function readReviewFiles(files: ReviewFiles, mode: ReadMode): ReviewFilesRead {
  const reading = newReading(mode);
  const sorted = sortFiles(files, reading);
  const reviewJson = readJson(sorted.reviewJson, reading);
  const overview = sorted.reviewMd === null ? null : readOverview(sorted.reviewMd, reading);
  const patch = sorted.patch === null ? null : readPatch(sorted.patch, reading);
  // Without a readable review.json the folder is refused anyway; don't refuse its ranges twice.
  const draft = reviewJson === null || isDraft(reviewJson);
  const layers = readLayers(sorted.layers, draft, reading);
  const comments = readFindings(sorted.findings, reading);
  if (reading.problems.length > 0 || reviewJson === null) {
    return { ok: false, problems: reading.problems };
  }
  return {
    ok: true,
    reviewJson,
    overview,
    layers,
    comments,
    patch,
    locations: reading.locations,
    leftOut:
      mode === "tolerant"
        ? leftOutOf(reading.droppedKeys, reading.wholeFileRanges, reading.droppedFiles)
        : null,
  };
}

type DraftEntries = {
  reviewJson: ReviewJson;
  layers: FolderLayer[];
  comments: ReviewComment[];
  locations: FileLocations;
};

export function readDraftEntries(files: ReviewFiles): DraftEntries | null {
  const reading = newReading("tolerant");
  const sorted = sortFiles(files, reading);
  const reviewJson = readJson(sorted.reviewJson, reading);
  if (reviewJson === null) {
    return null;
  }
  const layers = readLayers(sorted.layers, isDraft(reviewJson), reading);
  const comments = readFindings(sorted.findings, reading);
  return { reviewJson, layers, comments, locations: reading.locations };
}

type ReviewFromFiles =
  | {
      ok: true;
      artifact: ReviewArtifact;
      reviewJson: SealedReviewJson;
      locations: FileLocations;
      leftOut: ReviewLeftOut | null;
    }
  | { ok: false; problems: readonly ReviewFileProblem[] };

export function reviewFromFiles(files: ReviewFiles, mode: ReadMode): ReviewFromFiles {
  const read = readReviewFiles(files, mode);
  if (!read.ok) {
    return read;
  }
  const json = read.reviewJson;
  if (isDraft(json)) {
    return {
      ok: false,
      problems: [{ file: REVIEW_JSON, line: 1, column: 1, kind: "draftNotSealed" }],
    };
  }
  const parsed = ReviewArtifact.safeParse({
    repo: json.repo,
    base: json.base,
    head: json.head,
    ...(json.reviewedHead === undefined ? {} : { reviewedHead: json.reviewedHead }),
    ...(json.pr === undefined ? {} : { pr: json.pr }),
    ...(read.patch === null ? {} : { patch: read.patch }),
    ...(read.overview === null ? {} : { overview: read.overview }),
    comments: read.comments,
    layers: read.layers,
  });
  if (!parsed.success) {
    return {
      ok: false,
      problems: parsed.error.issues.map((issue) => {
        const location = locationOf(read.locations, issue.path) ?? { file: REVIEW_JSON, line: 1 };
        return {
          ...location,
          column: 1,
          kind: "artifactInvalid",
          path: z.core.toDotPath(issue.path),
          message: issue.message,
        };
      }),
    };
  }
  return {
    ok: true,
    artifact: parsed.data,
    reviewJson: json,
    locations: read.locations,
    leftOut: read.leftOut,
  };
}

function locationOf(locations: FileLocations, path: readonly PropertyKey[]): TextLocation | null {
  for (let length = path.length; length >= 0; length -= 1) {
    const found = locations.get(z.core.toDotPath(path.slice(0, length)));
    if (found !== undefined) {
      return found;
    }
  }
  return null;
}

function sortFiles(files: ReviewFiles, reading: Reading): Sorted {
  const sorted: Sorted = {
    reviewJson: null,
    reviewMd: null,
    patch: null,
    layers: [],
    findings: new Map(),
  };
  for (const [path, bytes] of files) {
    const name = classifyPath(path);
    switch (name.kind) {
      case "reviewJson":
        sorted.reviewJson = bytes;
        break;
      case "reviewMd":
        sorted.reviewMd = bytes;
        break;
      case "patch":
        sorted.patch = bytes;
        break;
      case "layer":
        sorted.layers.push({ path, folders: name.folders, stem: name.stem, bytes });
        break;
      case "finding": {
        const finding = sorted.findings.get(name.stem) ?? {};
        finding[name.part] = { path, bytes };
        sorted.findings.set(name.stem, finding);
        break;
      }
      case "tooDeep":
        reading.problems.push({
          file: path,
          line: 1,
          column: 1,
          kind: "tooDeep",
          depth: name.depth,
        });
        break;
      case "ignored":
        break;
      case "unknown":
        unknownFile(path, reading);
        break;
      default:
        assertNever(name);
    }
  }
  return sorted;
}

function unknownFile(path: string, reading: Reading): void {
  if (reading.mode === "strict") {
    reading.problems.push({ file: path, line: 1, column: 1, kind: "unknownFile" });
  } else {
    reading.droppedFiles.push(path);
  }
}

function readJson(bytes: Uint8Array | null, reading: Reading): ReviewJson | null {
  if (bytes === null) {
    reading.problems.push({ file: REVIEW_JSON, line: 1, column: 1, kind: "reviewJsonMissing" });
    return null;
  }
  const decoded = decodeText(REVIEW_JSON, bytes, "json");
  if (!decoded.ok) {
    reading.problems.push(decoded.problem);
    return null;
  }
  const read = readReviewJson(decoded.text, reading.mode);
  if (!read.ok) {
    reading.problems.push(...read.problems);
    return null;
  }
  reading.droppedKeys.push(...read.dropped);
  for (const field of ["repo", "base", "head", "reviewedHead", "pr"]) {
    reading.locations.set(field, { file: REVIEW_JSON, line: 1 });
  }
  return read.reviewJson;
}

function readPatch(bytes: Uint8Array, reading: Reading): string | null {
  const decoded = decodeText(PATCH_DIFF, bytes, "patch");
  if (!decoded.ok) {
    reading.problems.push(decoded.problem);
    return null;
  }
  if (decoded.text === "") {
    emptyText(PATCH_DIFF, 1, "patch", reading);
    return null;
  }
  reading.locations.set("patch", { file: PATCH_DIFF, line: 1 });
  return decoded.text;
}

function readOverview(bytes: Uint8Array, reading: Reading): ReviewOverview | null {
  const read = readMarkdown(REVIEW_MD, bytes, OverviewKeys, reading);
  if (read === null) {
    return null;
  }
  if (read.text === "") {
    emptyText(REVIEW_MD, read.textLine, "overview body", reading);
    return null;
  }
  locate(reading, "overview", REVIEW_MD, 1);
  locateKey(reading, "overview.title", REVIEW_MD, read.entries.get("title"));
  locateKey(reading, "overview.verdict", REVIEW_MD, read.entries.get("verdict"));
  locateKey(reading, "overview.because", REVIEW_MD, read.entries.get("because"));
  locateKey(reading, "overview.about", REVIEW_MD, read.entries.get("about"));
  locate(reading, "overview.body", REVIEW_MD, read.textLine);
  const { title, verdict, because, about } = read.fields;
  return {
    title,
    body: read.text,
    ...(verdict === undefined ? {} : { verdict }),
    ...(because === undefined ? {} : { because }),
    ...(about === undefined ? {} : { about }),
  };
}
