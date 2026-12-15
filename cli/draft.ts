import { randomUUID } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import * as z from "zod";
import { errnoCode, errorMessage } from "../src/shared/errors";
import { readFolder } from "../src/shared/node/review-store/folder";
import { digestOf } from "../src/shared/node/review-store/write";
import { REVIEW_JSON, type ReviewFiles } from "../src/shared/review-files/names";
import {
  isDraft,
  readReviewJson,
  REVIEW_FORMAT,
  type DraftReviewJson,
} from "../src/shared/review-files/review-json";
import { decodeText } from "../src/shared/review-files/text";
import type { CliError } from "./errors";
import { capturePatch, git } from "./git";
import { DRAFT_DIR, sourceError } from "./review-source";

export const DRAFT_EXCLUDE = "/.rvw/";

export function draftReviewJsonText(json: DraftReviewJson): string {
  const { repo, base, head, pr, pinned } = json;
  const ordered = {
    format: REVIEW_FORMAT,
    repo,
    base,
    head,
    ...(pr === undefined ? {} : { pr }),
    pinned: { base: pinned.base, head: pinned.head },
  };
  return `${JSON.stringify(ordered, null, 2)}\n`;
}

export type PinCheck =
  | { readonly ok: true; readonly base: string; readonly head: string }
  | { readonly ok: false; readonly error: CliError };

export function checkPins(env: NodeJS.ProcessEnv, draft: DraftReviewJson): PinCheck {
  const ends = [
    ["base", draft.base, draft.pinned.base],
    ["head", draft.head, draft.pinned.head],
  ] as const;
  for (const [end, ref, pinned] of ends) {
    const now = resolveCommit(env, draft.repo, ref);
    if (now !== pinned) {
      const message =
        now === null
          ? `the draft pins ${end} ${ref} at ${pinned.slice(0, 12)}, and ${ref} no longer resolves — rvw init --repin --${end} ${pinned} keeps reviewing the pinned commit, or --repin --${end} <ref> moves the draft onto another ref; its files are kept either way`
          : `the draft pins ${end} ${ref} at ${pinned.slice(0, 12)}, and ${ref} is now at ${now.slice(0, 12)} — run rvw init --repin to review the commit it names now`;
      return { ok: false, error: { code: "pinMoved", message } };
    }
  }
  return { ok: true, base: draft.pinned.base, head: draft.pinned.head };
}

export type PinnedPatch =
  | { readonly ok: true; readonly patch: string; readonly base: string; readonly head: string }
  | { readonly ok: false; readonly error: CliError };

export function pinnedPatch(env: NodeJS.ProcessEnv, draft: DraftReviewJson): PinnedPatch {
  const pins = checkPins(env, draft);
  if (!pins.ok) {
    return pins;
  }
  const capture = capturePatch(env, draft.repo, pins.base, pins.head);
  return capture.ok
    ? { ok: true, patch: capture.patch, base: pins.base, head: pins.head }
    : { ok: false, error: { code: "gitFailed", message: capture.message } };
}

export function checkPinsNow(
  env: NodeJS.ProcessEnv,
  draft: DraftReviewJson,
): { ok: true; pinned: DraftReviewJson["pinned"] } | { ok: false; error: CliError } {
  const base = resolveCommit(env, draft.repo, draft.base);
  const head = resolveCommit(env, draft.repo, draft.head);
  if (base === null || head === null) {
    const [end, ref, pinned] =
      base === null
        ? (["base", draft.base, draft.pinned.base] as const)
        : (["head", draft.head, draft.pinned.head] as const);
    return {
      ok: false,
      error: {
        code: "badRef",
        message: `the draft's ${end} ${ref} names no commit in ${draft.repo} now — rvw init --repin --${end} ${pinned} keeps reviewing the commit it was pinned at, or --repin --${end} <ref> names one that resolves; the draft's files are kept`,
      },
    };
  }
  return { ok: true, pinned: { base, head } };
}

export function resolveCommit(env: NodeJS.ProcessEnv, repo: string, ref: string): string | null {
  const resolved = git(env, repo, {
    subcommand: "rev-parse",
    args: ["--verify", `${ref}^{commit}`],
  });
  return resolved.ok ? resolved.stdout.trim() : null;
}

export function excludeDrafts(
  env: NodeJS.ProcessEnv,
  repo: string,
): { ok: true; added: boolean } | { ok: false; error: CliError } {
  const located = git(env, repo, { subcommand: "rev-parse", args: ["--git-path", "info/exclude"] });
  if (!located.ok) {
    return { ok: false, error: { code: "gitFailed", message: located.message } };
  }
  const path = resolve(repo, located.stdout.trim());
  try {
    const existing = existsSync(path) ? readFileSync(path, "utf8") : "";
    if (existing.split("\n").some((line) => line.trim() === DRAFT_EXCLUDE)) {
      return { ok: true, added: false };
    }
    mkdirSync(dirname(path), { recursive: true });
    const separator = existing === "" || existing.endsWith("\n") ? "" : "\n";
    appendFileSync(path, `${separator}${DRAFT_EXCLUDE}\n`);
    return { ok: true, added: true };
  } catch (error) {
    return {
      ok: false,
      error: {
        code: "writeFailed",
        message: `cannot add ${DRAFT_EXCLUDE} to ${path}: ${errorMessage(error)}`,
      },
    };
  }
}

export type DraftWrite =
  | { ok: true }
  | { ok: false; code: "exists" }
  | { ok: false; error: CliError };

export function writeDraftFolder(root: string, files: ReviewFiles): DraftWrite {
  if (existsSync(root)) {
    return { ok: false, code: "exists" };
  }
  const temp = join(dirname(root), `.${basename(root)}-${randomUUID()}`);
  try {
    mkdirSync(temp, { recursive: true });
    for (const [path, bytes] of files) {
      const file = join(temp, path);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, bytes, { flag: "wx" });
    }
    renameSync(temp, root);
    return { ok: true };
  } catch (error) {
    rmSync(temp, { recursive: true, force: true });
    const errno = errnoCode(error);
    return errno === "ENOTEMPTY" || errno === "EEXIST"
      ? { ok: false, code: "exists" }
      : {
          ok: false,
          error: { code: "writeFailed", message: `cannot write ${root}: ${errorMessage(error)}` },
        };
  }
}

export function replaceDraftFolder(root: string, files: ReviewFiles): DraftWrite {
  const aside = join(dirname(root), `.${basename(root)}-replaced-${randomUUID()}`);
  try {
    renameSync(root, aside);
  } catch (error) {
    return {
      ok: false,
      error: { code: "writeFailed", message: `cannot move ${root} aside: ${errorMessage(error)}` },
    };
  }
  const written = writeDraftFolder(root, files);
  if (!written.ok) {
    try {
      renameSync(aside, root);
    } catch (error) {
      return {
        ok: false,
        error: {
          code: "writeFailed",
          message: `cannot write ${root}, and the earlier draft stays at ${aside}: ${errorMessage(error)}`,
        },
      };
    }
    return written;
  }
  try {
    rmSync(aside, { recursive: true, force: true });
  } catch {
    // Left dot-named beside the new draft; the earlier one was emitted, so nothing is lost.
  }
  return { ok: true };
}

export const EMITTED_STAMP = ".emitted.json";

const EmittedStamp = z.strictObject({
  digest: z.string(),
  out: z.string().refine((path) => isAbsolute(path)),
});

export function stampEmitted(
  root: string,
  files: ReviewFiles,
  out: string,
): { ok: true } | { ok: false; error: CliError } {
  const path = join(root, EMITTED_STAMP);
  const stamp: z.infer<typeof EmittedStamp> = { digest: digestOf(files), out };
  try {
    writeFileSync(path, `${JSON.stringify(stamp, null, 2)}\n`);
    return { ok: true };
  } catch (error) {
    return {
      ok: false,
      error: { code: "writeFailed", message: `cannot write ${path}: ${errorMessage(error)}` },
    };
  }
}

export type ExistingDraft =
  | { readonly kind: "none" }
  | { readonly kind: "emitted"; readonly out: string }
  | { readonly kind: "unemitted" };

export async function existingDraft(root: string): Promise<ExistingDraft> {
  if (!existsSync(root)) {
    return { kind: "none" };
  }
  const stamp = readStamp(root);
  if (stamp === null) {
    return { kind: "unemitted" };
  }
  const folder = await readFolder(root);
  return folder.ok && digestOf(folder.files) === stamp.digest && existsSync(stamp.out)
    ? { kind: "emitted", out: stamp.out }
    : { kind: "unemitted" };
}

function readStamp(root: string): z.infer<typeof EmittedStamp> | null {
  try {
    const parsed = EmittedStamp.safeParse(
      JSON.parse(readFileSync(join(root, EMITTED_STAMP), "utf8")),
    );
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export type OpenedDraft = {
  readonly root: string;
  readonly files: ReviewFiles;
  readonly reviewJson: DraftReviewJson;
};

export type DraftOpen =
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
  const toplevel = git(env, resolve(cwd, repo ?? "."), {
    subcommand: "rev-parse",
    args: ["--show-toplevel"],
  });
  if (!toplevel.ok) {
    return { kind: "none" };
  }
  const path = join(toplevel.stdout.trim(), DRAFT_DIR, REVIEW_JSON);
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

export function writeDraftFile(
  root: string,
  path: string,
  bytes: Uint8Array,
  replace: boolean,
): { ok: true } | { ok: false; error: CliError } {
  const file = join(root, path);
  try {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, bytes, { flag: replace ? "w" : "wx" });
    return { ok: true };
  } catch (error) {
    return {
      ok: false,
      error:
        errnoCode(error) === "EEXIST"
          ? {
              code: "outExists",
              message: `${path} is already in the draft — another writer took the name since the folder was read`,
            }
          : { code: "writeFailed", message: `cannot write ${file}: ${errorMessage(error)}` },
    };
  }
}

export function writeNewDraftFiles(
  root: string,
  files: ReviewFiles,
): { ok: true } | { ok: false; error: CliError } {
  const taken = [...files.keys()].filter((path) => existsSync(join(root, path)));
  if (taken.length > 0) {
    return {
      ok: false,
      error: {
        code: "outExists",
        message: `${taken.join(", ")} already in the draft at ${root} — nothing written`,
      },
    };
  }
  const written: string[] = [];
  for (const [path, bytes] of files) {
    const write = writeDraftFile(root, path, bytes, false);
    if (!write.ok) {
      for (const done of written) {
        rmSync(join(root, done), { force: true });
      }
      return {
        ok: false,
        error: { code: write.error.code, message: `${write.error.message} — nothing written` },
      };
    }
    written.push(path);
  }
  return { ok: true };
}
