import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { errorMessage } from "../src/shared/errors";
import { readFolder } from "../src/shared/node/review-store/folder";
import { REVIEW_JSON, type ReviewFiles } from "../src/shared/review-files/names";
import {
  isDraft,
  readReviewJson,
  type DraftReviewJson,
} from "../src/shared/review-files/review-json";
import { decodeText } from "../src/shared/review-files/text";
import type { CliError } from "./errors";
import { toplevel } from "./git";
import { DRAFT_DIR } from "./review-source";
import { sourceError } from "./source-error";

export type OpenedDraft = {
  readonly root: string;
  readonly files: ReviewFiles;
  readonly reviewJson: DraftReviewJson;
};

type DraftOpen =
  | { ok: true; draft: OpenedDraft }
  | { ok: false; why: "unreadable"; error: CliError }
  | { ok: false; why: "noReviewJson" | "written" };

export async function openDraft(root: string): Promise<DraftOpen> {
  const folder = await readFolder(root);
  if (!folder.ok) {
    return { ok: false, why: "unreadable", error: sourceError(root, folder) };
  }
  const read = draftReviewJsonOf(folder.files.get(REVIEW_JSON));
  return read.ok
    ? { ok: true, draft: { root, files: folder.files, reviewJson: read.reviewJson } }
    : read;
}

type OpenedOrRefused = { ok: true; draft: OpenedDraft } | { ok: false; error: CliError };

export async function openDraftAs(
  root: string,
  shownAs: string,
  noReviewJson: CliError,
): Promise<OpenedOrRefused> {
  const opened = await openDraft(root);
  if (opened.ok) {
    return opened;
  }
  switch (opened.why) {
    case "unreadable":
      return opened;
    case "noReviewJson":
      return { ok: false, error: noReviewJson };
    case "written":
      return { ok: false, error: writtenNotDraft(shownAs) };
  }
}

export function writtenNotDraft(shownAs: string): CliError {
  return {
    code: "badArtifactPath",
    message: `${shownAs} is a written review, not a draft — rvw unpack --draft ${shownAs} makes an editable draft of it`,
  };
}

function draftReviewJsonOf(
  bytes: Uint8Array | undefined,
): { ok: true; reviewJson: DraftReviewJson } | { ok: false; why: "noReviewJson" | "written" } {
  const decoded = bytes === undefined ? null : decodeText(REVIEW_JSON, bytes, "json");
  const read = decoded?.ok === true ? readReviewJson(decoded.text, "strict") : null;
  if (read === null || !read.ok) {
    return { ok: false, why: "noReviewJson" };
  }
  if (!isDraft(read.reviewJson)) {
    return { ok: false, why: "written" };
  }
  return { ok: true, reviewJson: read.reviewJson };
}

export type DraftInCheckout =
  | { readonly kind: "none" }
  | { readonly kind: "draft"; readonly reviewJson: DraftReviewJson }
  | { readonly kind: "unreadable"; readonly error: CliError };

export function draftInCheckout(
  env: NodeJS.ProcessEnv,
  cwd: string,
  repo: string | undefined,
): DraftInCheckout {
  const top = toplevel(env, resolve(cwd, repo ?? "."));
  if (!top.ok) {
    return { kind: "none" };
  }
  const path = join(top.path, DRAFT_DIR, REVIEW_JSON);
  if (!existsSync(path)) {
    return { kind: "none" };
  }
  let bytes: Uint8Array;
  try {
    bytes = readFileSync(path);
  } catch (error) {
    return {
      kind: "unreadable",
      error: { code: "artifactUnreadable", message: `cannot read ${path}: ${errorMessage(error)}` },
    };
  }
  const read = draftReviewJsonOf(bytes);
  if (read.ok) {
    return { kind: "draft", reviewJson: read.reviewJson };
  }
  const what =
    read.why === "written" ? "is a written review's, not a draft's" : "does not read as a draft's";
  return {
    kind: "unreadable",
    error: {
      code: "noDraft",
      message: `${path} ${what}, so it pins no range — rvw check says why, or pass --base to name one`,
    },
  };
}
