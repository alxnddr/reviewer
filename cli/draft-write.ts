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
import { basename, dirname, join, resolve } from "node:path";
import { errnoCode, errorMessage } from "../src/shared/errors";
import type { ReviewFiles } from "../src/shared/review-files/names";
import { REVIEW_FORMAT, type DraftReviewJson } from "../src/shared/review-files/review-json";
import type { CliError } from "./errors";
import { git } from "./git";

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

type DraftWrite = { ok: true } | { ok: false; code: "exists" } | { ok: false; error: CliError };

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
