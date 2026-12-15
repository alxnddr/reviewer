import * as z from "zod";
import { assertNever } from "../assert";
import { readPlace, readRangeItem } from "../markdown";
import {
  ReviewArtifact,
  ReviewComment,
  ReviewLayerInput,
  ReviewLayerRange,
  ReviewOverview,
} from "../review";
import { leftOutOf, type ReviewLeftOut } from "../review-left-out";
import {
  blockItems,
  readFrontMatter,
  type FrontMatter,
  type FrontMatterEntry,
  type FrontMatterRead,
  type FrontMatterItem,
} from "./front-matter";
import {
  byNumberedName,
  classifyPath,
  FINDINGS_DIR,
  LAYERS_DIR,
  PATCH_DIFF,
  REVIEW_JSON,
  REVIEW_MD,
  type FindingPart,
  type ReviewFiles,
} from "./names";
import type { ReadMode, ReviewFileProblem, TextField } from "./problems";
import { isDraft, readReviewJson, type ReviewJson, type SealedReviewJson } from "./review-json";
import { decodeText, splitFrontMatter, withoutFinalNewline } from "./text";

export type WholeFileRange = { file: string; note?: string };
export type FolderLayerRange = ReviewLayerRange | WholeFileRange;

export type FolderLayer = Omit<ReviewLayerInput, "ranges" | "children"> & {
  ranges: FolderLayerRange[];
  children: FolderLayer[];
};

export type TextLocation = { file: string; line: number };

export type FileLocations = ReadonlyMap<string, TextLocation>;

export type ReviewFilesRead =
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

export const OverviewKeys = z.object({
  title: ReviewOverview.shape.title,
  verdict: ReviewOverview.shape.verdict,
  because: ReviewOverview.shape.because,
  about: ReviewOverview.shape.about,
});
export const LayerKeys = z.object({
  label: ReviewLayerInput.shape.label,
  summary: ReviewLayerInput.shape.summary,
  skim: z.literal("true").optional(),
  ranges: z.unknown().optional(),
});
export const FindingKeys = z.object({
  at: z.string(),
  severity: ReviewComment.shape.severity,
  tag: ReviewComment.shape.tag,
});

const RANGES_KEY = "ranges";
const AT_KEY = "at";

type Reading = {
  mode: ReadMode;
  problems: ReviewFileProblem[];
  droppedKeys: string[];
  droppedFiles: string[];
  wholeFileRanges: number;
  locations: Map<string, TextLocation>;
};

type LayerEntry = {
  path: string;
  folders: readonly string[];
  stem: string | null;
  bytes: Uint8Array;
};

type FindingFiles = Partial<Record<FindingPart, { path: string; bytes: Uint8Array }>>;

type Sorted = {
  reviewJson: Uint8Array | null;
  reviewMd: Uint8Array | null;
  patch: Uint8Array | null;
  layers: LayerEntry[];
  findings: Map<string, FindingFiles>;
};

export function readReviewFiles(files: ReviewFiles, mode: ReadMode): ReviewFilesRead {
  const reading: Reading = {
    mode,
    problems: [],
    droppedKeys: [],
    droppedFiles: [],
    wholeFileRanges: 0,
    locations: new Map(),
  };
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

export type DraftEntries = {
  reviewJson: ReviewJson;
  layers: FolderLayer[];
  comments: ReviewComment[];
  locations: FileLocations;
};

export function readDraftEntries(files: ReviewFiles): DraftEntries | null {
  const reading: Reading = {
    mode: "tolerant",
    problems: [],
    droppedKeys: [],
    droppedFiles: [],
    wholeFileRanges: 0,
    locations: new Map(),
  };
  const sorted = sortFiles(files, reading);
  const reviewJson = readJson(sorted.reviewJson, reading);
  if (reviewJson === null) {
    return null;
  }
  const layers = readLayers(sorted.layers, isDraft(reviewJson), reading);
  const comments = readFindings(sorted.findings, reading);
  return { reviewJson, layers, comments, locations: reading.locations };
}

export type ReviewFromFiles =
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

export function locationOf(
  locations: FileLocations,
  path: readonly PropertyKey[],
): TextLocation | null {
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

function emptyText(file: string, line: number, field: TextField, reading: Reading): void {
  reading.problems.push({ file, line, column: 1, kind: "emptyText", field });
}

type MarkdownRead<T> = { fields: T; entries: FrontMatter; text: string; textLine: number };

function readMarkdown<S extends z.ZodObject>(
  path: string,
  bytes: Uint8Array,
  keys: S,
  reading: Reading,
): MarkdownRead<z.output<S>> | null {
  const decoded = decodeText(path, bytes, "markdown");
  if (!decoded.ok) {
    reading.problems.push(decoded.problem);
    return null;
  }
  const split = splitFrontMatter(path, decoded.text);
  if (!split.ok) {
    reading.problems.push(split.problem);
    return null;
  }
  const frontMatter = readFrontMatter(path, split.split.yaml, new Set(Object.keys(keys.shape)));
  if (!frontMatter.ok) {
    reading.problems.push(...frontMatter.problems);
    return null;
  }
  const fields = readKeys(path, frontMatter, keys, reading);
  return fields === null
    ? null
    : {
        fields,
        entries: frontMatter.entries,
        text: split.split.text,
        textLine: split.split.textLine,
      };
}

function readKeys<S extends z.ZodObject>(
  path: string,
  frontMatter: Extract<FrontMatterRead, { ok: true }>,
  keys: S,
  reading: Reading,
): z.output<S> | null {
  const { entries, unknownKeys } = frontMatter;
  const record: Record<string, unknown> = {};
  for (const entry of entries.values()) {
    record[entry.key] =
      entry.value.kind === "text" ? entry.value.value : entry.value.items.map((item) => item.value);
  }
  for (const unknown of unknownKeys) {
    if (reading.mode === "strict") {
      reading.problems.push({ file: path, ...unknown.at, kind: "unknownKey", key: unknown.key });
    } else {
      reading.droppedKeys.push(unknown.key);
    }
  }
  const parsed = keys.safeParse(record);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      reading.problems.push(keyProblem(path, entries, issue));
    }
    return null;
  }
  return reading.mode === "strict" && unknownKeys.length > 0 ? null : parsed.data;
}

function keyProblem(
  path: string,
  entries: FrontMatter,
  issue: z.core.$ZodIssue,
): ReviewFileProblem {
  const key = String(issue.path[0] ?? "");
  const entry = entries.get(key);
  return entry === undefined
    ? { file: path, line: 1, column: 1, kind: "missingKey", key }
    : { file: path, ...entry.at, kind: "fieldInvalid", key, message: issue.message };
}

function locate(reading: Reading, field: string, file: string, line: number): void {
  reading.locations.set(field, { file, line });
}

function locateKey(
  reading: Reading,
  field: string,
  file: string,
  entry: FrontMatterEntry | undefined,
): void {
  if (entry !== undefined) {
    locate(reading, field, file, entry.at.line);
  }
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

type LayerSiblings = { folder: string; field: string };

type Sibling =
  | { kind: "file"; name: string; entry: LayerEntry }
  | { kind: "folder"; name: string; folder: string };

type Outline = {
  files: Map<string, LayerEntry[]>;
  indexes: Map<string, LayerEntry>;
  subfolders: Map<string, Set<string>>;
};

function outlineOf(entries: readonly LayerEntry[]): Outline {
  const outline: Outline = { files: new Map(), indexes: new Map(), subfolders: new Map() };
  for (const entry of entries) {
    const folder = entry.folders.join("/");
    if (entry.stem === null) {
      outline.indexes.set(folder, entry);
    } else {
      const files = outline.files.get(folder);
      if (files === undefined) {
        outline.files.set(folder, [entry]);
      } else {
        files.push(entry);
      }
    }
    entry.folders.forEach((name, depth) => {
      const parent = entry.folders.slice(0, depth).join("/");
      const names = outline.subfolders.get(parent) ?? new Set<string>();
      names.add(name);
      outline.subfolders.set(parent, names);
    });
  }
  return outline;
}

function readLayers(
  entries: readonly LayerEntry[],
  draft: boolean,
  reading: Reading,
): FolderLayer[] {
  const outline = outlineOf(entries);
  const readSiblings = ({ folder, field }: LayerSiblings): FolderLayer[] => {
    const files = (outline.files.get(folder) ?? []).map(
      (entry): Sibling => ({ kind: "file", name: `${entry.stem ?? ""}.md`, entry }),
    );
    const folders = [...(outline.subfolders.get(folder) ?? [])].map(
      (name): Sibling => ({
        kind: "folder",
        name,
        folder: folder === "" ? name : `${folder}/${name}`,
      }),
    );
    const siblings = [...files, ...folders].toSorted((a, b) => byNumberedName(a.name, b.name));
    return siblings.flatMap((sibling, position) => {
      const at = `${field}[${position}]`;
      if (sibling.kind === "file") {
        const layer = readLayer(sibling.entry, at, draft, reading);
        return layer === null ? [] : [{ ...layer, children: [] }];
      }
      const index = outline.indexes.get(sibling.folder);
      if (index === undefined) {
        reading.problems.push({
          file: `${LAYERS_DIR}/${sibling.folder}/`,
          line: 1,
          column: 1,
          kind: "missingIndex",
        });
        return [];
      }
      const layer = readLayer(index, at, draft, reading);
      const children = readSiblings({ folder: sibling.folder, field: `${at}.children` });
      return layer === null ? [] : [{ ...layer, children }];
    });
  };
  return readSiblings({ folder: "", field: "layers" });
}

type LayerFields = Omit<FolderLayer, "children">;

function readLayer(
  entry: LayerEntry,
  field: string,
  draft: boolean,
  reading: Reading,
): LayerFields | null {
  const { path } = entry;
  const read = readMarkdown(path, entry.bytes, LayerKeys, reading);
  if (read === null) {
    return null;
  }
  const ranges = rangeItems(path, read.entries.get(RANGES_KEY), field, draft, reading);
  locate(reading, field, path, 1);
  locateKey(reading, `${field}.label`, path, read.entries.get("label"));
  locateKey(reading, `${field}.summary`, path, read.entries.get("summary"));
  locateKey(reading, `${field}.skim`, path, read.entries.get("skim"));
  locateKey(reading, `${field}.ranges`, path, read.entries.get(RANGES_KEY));
  if (read.text !== "") {
    locate(reading, `${field}.description`, path, read.textLine);
  }
  const { label, summary, skim } = read.fields;
  return {
    label,
    ...(summary === undefined ? {} : { summary }),
    ...(read.text === "" ? {} : { description: read.text }),
    ranges,
    ...(skim === undefined ? {} : { skim: true }),
  };
}

function rangeItems(
  path: string,
  entry: FrontMatterEntry | undefined,
  field: string,
  draft: boolean,
  reading: Reading,
): FolderLayerRange[] {
  if (entry === undefined) {
    return [];
  }
  const items: readonly FrontMatterItem[] =
    entry.value.kind === "text" ? blockItems(entry.value) : entry.value.items;
  const ranges: FolderLayerRange[] = [];
  for (const item of items) {
    const range = rangeOf(path, item, draft, reading);
    if (range !== null) {
      locate(reading, `${field}.ranges[${ranges.length}]`, path, item.at.line);
      ranges.push(range);
    }
  }
  return ranges;
}

function rangeOf(
  path: string,
  item: FrontMatterItem,
  draft: boolean,
  reading: Reading,
): FolderLayerRange | null {
  const read = readRangeItem(item.value);
  if (read === null) {
    reading.problems.push({
      file: path,
      ...item.at,
      kind: "badPlace",
      value: item.value,
      lines: "optional",
    });
    return null;
  }
  if (read.note !== null) {
    const note = ReviewLayerRange.shape.note.safeParse(read.note);
    if (!note.success) {
      const message = note.error.issues[0]?.message ?? "not a note";
      reading.problems.push({
        file: path,
        ...item.at,
        kind: "fieldInvalid",
        key: RANGES_KEY,
        message,
      });
      return null;
    }
  }
  const note = read.note === null ? {} : { note: read.note };
  if (read.span !== null) {
    return { file: read.file, ...read.span, ...note };
  }
  if (draft) {
    return { file: read.file, ...note };
  }
  if (reading.mode === "strict") {
    reading.problems.push({ file: path, ...item.at, kind: "wholeFileSealed", value: item.value });
  } else {
    reading.wholeFileRanges += 1;
  }
  return null;
}

function readFindings(
  findings: ReadonlyMap<string, FindingFiles>,
  reading: Reading,
): ReviewComment[] {
  const stems = [...findings.keys()].toSorted(byNumberedName);
  const comments: ReviewComment[] = [];
  for (const stem of stems) {
    const files = findings.get(stem) ?? {};
    const body = files.body;
    if (body === undefined) {
      for (const sibling of [files.evidence, files.postable]) {
        if (sibling !== undefined) {
          orphan(sibling.path, `${FINDINGS_DIR}/${stem}.md`, reading);
        }
      }
      continue;
    }
    const comment = readFinding(body, files, `comments[${comments.length}]`, reading);
    if (comment !== null) {
      comments.push(comment);
    }
  }
  return comments;
}

function orphan(path: string, finding: string, reading: Reading): void {
  if (reading.mode === "strict") {
    reading.problems.push({ file: path, line: 1, column: 1, kind: "orphanSibling", finding });
  } else {
    reading.droppedFiles.push(path);
  }
}

type FindingFile = { path: string; bytes: Uint8Array };

function readFinding(
  body: FindingFile,
  files: FindingFiles,
  field: string,
  reading: Reading,
): ReviewComment | null {
  const read = readMarkdown(body.path, body.bytes, FindingKeys, reading);
  const evidence =
    files.evidence === undefined ? undefined : readSibling(files.evidence, "evidence", reading);
  const postable =
    files.postable === undefined ? undefined : readSibling(files.postable, "postable", reading);
  if (read === null) {
    return null;
  }
  const atEntry = read.entries.get(AT_KEY);
  const place = readPlace(read.fields.at);
  if (place === null) {
    reading.problems.push({
      file: body.path,
      ...(atEntry?.at ?? { line: 1, column: 1 }),
      kind: "badPlace",
      value: read.fields.at,
      lines: "required",
    });
  }
  if (read.text === "") {
    emptyText(body.path, read.textLine, "body", reading);
  }
  if (place === null || read.text === "" || evidence === null || postable === null) {
    return null;
  }
  locateKey(reading, field, body.path, atEntry);
  locateKey(reading, `${field}.severity`, body.path, read.entries.get("severity"));
  locateKey(reading, `${field}.tag`, body.path, read.entries.get("tag"));
  locate(reading, `${field}.body`, body.path, read.textLine);
  if (files.evidence !== undefined) {
    locate(reading, `${field}.evidence`, files.evidence.path, 1);
  }
  if (files.postable !== undefined) {
    locate(reading, `${field}.postable`, files.postable.path, 1);
  }
  const { severity, tag } = read.fields;
  return {
    file: place.file,
    ...place.span,
    body: read.text,
    ...(tag === undefined ? {} : { tag }),
    ...(severity === undefined ? {} : { severity }),
    ...(evidence === undefined ? {} : { evidence }),
    ...(postable === undefined ? {} : { postable }),
  };
}

function readSibling(
  file: FindingFile,
  field: "evidence" | "postable",
  reading: Reading,
): string | null {
  const decoded = decodeText(file.path, file.bytes, "markdown");
  if (!decoded.ok) {
    reading.problems.push(decoded.problem);
    return null;
  }
  const text = withoutFinalNewline(decoded.text);
  if (text === "") {
    emptyText(file.path, 1, field, reading);
    return null;
  }
  return text;
}
