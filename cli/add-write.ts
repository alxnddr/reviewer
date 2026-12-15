import type { ReviewArtifact, ReviewComment } from "../src/shared/review";
import { REVIEW_JSON } from "../src/shared/review-files/names";
import { readReviewFiles } from "../src/shared/review-files/read";
import type { FolderLayer } from "../src/shared/review-files/read-layers";
import { encodeText, withoutFinalNewline } from "../src/shared/review-files/text";
import type { ValidationProblem } from "../src/tools/review-problems";
import type { LocalContext, StdinText } from "./context";
import { openDraftAs, type OpenedDraft } from "./draft";
import { writeDraftFile } from "./draft-write";
import { PRETTY_FLAG, writeCannotRun, type CliError, type JsonLayout } from "./errors";
import { gateDraft } from "./gate";
import { writeRefusal, type LocatedProblem } from "./located";
import { defaultReviewPath } from "./review-source";

export type Refused = { readonly ok: false; readonly refused: readonly LocatedProblem[] };

export type CannotRun = { readonly ok: false; readonly error: CliError };

export type Failed = CannotRun | Refused;

export type Done = { readonly ok: true };

export const DONE: Done = { ok: true };

export const JSON_FLAGS = {
  json: { kind: "boolean", brief: "Report what was written as JSON on stdout", optional: true },
  pretty: PRETTY_FLAG,
} as const;

export function cannotRun(error: CliError): CannotRun {
  return { ok: false, error };
}

export function writeFailed(
  context: LocalContext,
  layout: JsonLayout | null,
  failed: Failed,
): void {
  if ("error" in failed) {
    writeCannotRun(context, layout, failed.error);
    return;
  }
  const header = `${failed.refused.length} problem(s) — nothing written`;
  writeRefusal(context, layout, header, failed.refused);
}

type Opened = { ok: true; draft: OpenedDraft } | CannotRun;

export async function draftHere(context: LocalContext): Promise<Opened> {
  const found = defaultReviewPath(context.env, context.cwd, undefined);
  if (!found.ok) {
    return found;
  }
  const root = found.path;
  return await openDraftAs(root, root, {
    code: "noDraft",
    message: `${root}/${REVIEW_JSON} is not a review.json rvw can read — rvw check says why, or remove .rvw/review and run rvw init`,
  });
}

export function noRoomAfter(after: string): CliError {
  return { code: "noRoom", message: `no id after ${after} — rename it to a shorter number` };
}

type Text = { ok: true; text: string } | CannotRun;

export function stdinText(context: LocalContext, what: string, usage: string): Text {
  const read = context.readStdinUnlessIdle();
  if (read.ok && read.bytes !== "") {
    return { ok: true, text: withoutFinalNewline(read.bytes) };
  }
  return cannotRun({ code: "textUnreadable", message: noText(read, what, usage) });
}

type Piped = { ok: true; piped: string | null; read: StdinText } | CannotRun;

export function pipedText(context: LocalContext, what: string): Piped {
  const read = context.readStdinUnlessIdle();
  if (!read.ok && read.reason === "failed") {
    return cannotRun({
      code: "textUnreadable",
      message: `cannot read ${what} from stdin: ${read.message}`,
    });
  }
  const piped = read.ok && read.bytes !== "" ? withoutFinalNewline(read.bytes) : null;
  return { ok: true, piped, read };
}

export function noText(read: StdinText, what: string, usage: string): string {
  if (read.ok) {
    return `nothing came on stdin, and ${what} comes there — ${usage}`;
  }
  switch (read.reason) {
    case "tty":
      return `${what} comes on stdin and a terminal is there — ${usage}`;
    case "silent":
      return `${what} comes on stdin, which is open with nothing on it — ${usage}`;
    case "failed":
      return `cannot read ${what} from stdin: ${read.message}`;
  }
}

export function readBack(
  draft: OpenedDraft,
  added: ReadonlyMap<string, string>,
  alongside: readonly string[] = [],
): ReturnType<typeof readReviewFiles> {
  const files = new Map<string, Uint8Array>();
  for (const path of [REVIEW_JSON, ...alongside]) {
    const bytes = draft.files.get(path);
    if (bytes !== undefined) {
      files.set(path, bytes);
    }
  }
  for (const [path, text] of added) {
    files.set(path, encodeText(text));
  }
  const read = readReviewFiles(files, "strict");
  return read.ok
    ? read
    : { ok: false, problems: read.problems.filter((problem) => added.has(problem.file)) };
}

export type Pinned = { readonly patch: string; readonly head: string };

type WritePart = { comments: readonly ReviewComment[]; layers: readonly FolderLayer[] };

type WriteGate =
  | CannotRun
  | { ok: true; kind: "refused"; problems: ValidationProblem[] }
  | { ok: true; kind: "placed"; artifact: ReviewArtifact };

export async function writeGate(
  env: NodeJS.ProcessEnv,
  draft: OpenedDraft,
  pinned: Pinned,
  part: WritePart,
): Promise<WriteGate> {
  const { repo, base, head } = draft.reviewJson;
  const gated = await gateDraft(
    env,
    { repo, head: pinned.head, diagramProse: null },
    {
      repo,
      base,
      head,
      patch: pinned.patch,
      comments: part.comments,
      layers: part.layers.map(({ description: _description, ...layer }) => layer),
    },
  );
  if (!gated.ok) {
    return gated;
  }
  const result = gated.value;
  return result.ok
    ? { ok: true, kind: "placed", artifact: result.artifact }
    : { ok: true, kind: "refused", problems: result.problems };
}

export function overwrite(root: string, files: ReadonlyMap<string, Uint8Array>): Done | CannotRun {
  for (const [path, bytes] of files) {
    const written = writeDraftFile(root, path, bytes, true);
    if (!written.ok) {
      return written;
    }
  }
  return DONE;
}

export function textOf(bytes: Uint8Array): string {
  return new TextDecoder().decode(bytes);
}
