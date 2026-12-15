import { readPlace } from "../markdown";
import type { ReviewComment } from "../review";
import type { FrontMatterEntry } from "./front-matter";
import { FindingKeys } from "./keys";
import { byNumberedName, FINDINGS_DIR, type FindingPart } from "./names";
import { emptyText, locate, locateKey, readMarkdown, type Reading } from "./reading";
import { decodeText, withoutFinalNewline } from "./text";

const AT_KEY = "at";

type FindingFile = { path: string; bytes: Uint8Array };

export type FindingFiles = Partial<Record<FindingPart, FindingFile>>;

type FindingSiblings = { evidence?: string; postable?: string };

export function readFindings(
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

function readFinding(
  body: FindingFile,
  files: FindingFiles,
  field: string,
  reading: Reading,
): ReviewComment | null {
  const read = readMarkdown(body.path, body.bytes, FindingKeys, reading);
  const siblings = readSiblings(files, reading);
  if (read === null) {
    return null;
  }
  const place = placeOf(body.path, read.fields.at, read.entries.get(AT_KEY), reading);
  if (read.text === "") {
    emptyText(body.path, read.textLine, "body", reading);
  }
  if (place === null || read.text === "" || siblings === null) {
    return null;
  }
  locateKey(reading, field, body.path, read.entries.get(AT_KEY));
  locateKey(reading, `${field}.severity`, body.path, read.entries.get("severity"));
  locateKey(reading, `${field}.tag`, body.path, read.entries.get("tag"));
  locate(reading, `${field}.body`, body.path, read.textLine);
  for (const part of ["evidence", "postable"] as const) {
    const sibling = files[part];
    if (sibling !== undefined) {
      locate(reading, `${field}.${part}`, sibling.path, 1);
    }
  }
  const { severity, tag } = read.fields;
  return {
    file: place.file,
    ...place.span,
    body: read.text,
    ...(tag === undefined ? {} : { tag }),
    ...(severity === undefined ? {} : { severity }),
    ...siblings,
  };
}

function placeOf(
  path: string,
  value: string,
  entry: FrontMatterEntry | undefined,
  reading: Reading,
): ReturnType<typeof readPlace> {
  const place = readPlace(value);
  if (place === null) {
    reading.problems.push({
      file: path,
      ...(entry?.at ?? { line: 1, column: 1 }),
      kind: "badPlace",
      value,
      lines: "required",
    });
  }
  return place;
}

function readSiblings(files: FindingFiles, reading: Reading): FindingSiblings | null {
  const evidence =
    files.evidence === undefined ? undefined : readSibling(files.evidence, "evidence", reading);
  const postable =
    files.postable === undefined ? undefined : readSibling(files.postable, "postable", reading);
  if (evidence === null || postable === null) {
    return null;
  }
  return {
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
