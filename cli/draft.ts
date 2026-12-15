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

// The draft folder's effects: its `review.json`, the pins it holds, writing it, and keeping it out
// of git. `rvw init` and `rvw unpack --draft` write a draft; `rvw check` and `rvw emit` hold one to
// its pins.
//
// This is the one place `rvw` writes inside the repository it reviews. Everything else it writes
// lands in `~/.rvw/reviews` or where `--out` says. The draft lives in the checkout on purpose: an
// agent sandbox allows writes there and nowhere else, and the draft is the agent's work in
// progress, beside the code it is about. It is kept out of git by `/.rvw/` in the repository's
// `info/exclude` (the common git dir's, so one line covers every worktree), which is why it never
// shows as untracked work: `git status`, a working-tree diff (`--exclude-standard`) and Review Pull
// Request…'s "holds work" check all pass over ignored files. The cost is the other side of that:
// `git worktree remove` deletes ignored files, so a draft not yet emitted goes with its worktree.

/** The line `info/exclude` gets: the draft directory at the top of the work tree, and only there. */
export const DRAFT_EXCLUDE = "/.rvw/";

/** A draft `review.json` as rvw writes it: keys in one order, two-space indented, one final newline
 * — the layout `sealedReviewJsonText` gives the sealed form, so the two read alike. */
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

/** The commits a draft's refs name now, when they are still the pinned ones. */
export type PinCheck =
  | { readonly ok: true; readonly base: string; readonly head: string }
  | { readonly ok: false; readonly error: CliError };

/** Each ref resolved again and held to its pin. A ref that moved, or no longer resolves, is
 * `pinMoved`: the range the draft was written against is gone, and reviewing whatever the ref
 * names now would place the author's lines against a diff they never read. */
export function checkPins(env: NodeJS.ProcessEnv, draft: DraftReviewJson): PinCheck {
  const ends = [
    ["base", draft.base, draft.pinned.base],
    ["head", draft.head, draft.pinned.head],
  ] as const;
  for (const [end, ref, pinned] of ends) {
    const now = resolveCommit(env, draft.repo, ref);
    if (now !== pinned) {
      // A ref that no longer resolves (a head branch deleted after merge) cannot be re-pinned
      // where it is, so the advice names the two ways that keep the draft: the pinned commit,
      // which still names exactly what was reviewed while it exists, or another ref.
      const message =
        now === null
          ? `the draft pins ${end} ${ref} at ${pinned.slice(0, 12)}, and ${ref} no longer resolves — rvw init --repin --${end} ${pinned} keeps reviewing the pinned commit, or --repin --${end} <ref> moves the draft onto another ref; its files are kept either way`
          : `the draft pins ${end} ${ref} at ${pinned.slice(0, 12)}, and ${ref} is now at ${now.slice(0, 12)} — run rvw init --repin to review the commit it names now`;
      return { ok: false, error: { code: "pinMoved", message } };
    }
  }
  return { ok: true, base: draft.pinned.base, head: draft.pinned.head };
}

/** The diff a draft pins, and the commits it was cut between. */
export type PinnedPatch =
  | { readonly ok: true; readonly patch: string; readonly base: string; readonly head: string }
  | { readonly ok: false; readonly error: CliError };

/** The draft's diff, captured between its pins once they are held (`checkPins`): the one reading
 * `rvw check`, `rvw add` and `rvw brief` cut a draft's diff with, so no two of them can place
 * one finding against different bytes. */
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

/** The commits a draft's refs name now, for `rvw init --repin`; a ref that resolves to nothing is
 * `badRef`, since there is no commit to pin it to. */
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

/** The commit `ref` names in `repo`, or null when it names none. */
export function resolveCommit(env: NodeJS.ProcessEnv, repo: string, ref: string): string | null {
  const resolved = git(env, repo, {
    subcommand: "rev-parse",
    args: ["--verify", `${ref}^{commit}`],
  });
  return resolved.ok ? resolved.stdout.trim() : null;
}

/** Adds `DRAFT_EXCLUDE` to the repository's `info/exclude` unless a line already says it. `added`
 * says whether this run wrote it. `rev-parse --git-path` names the file in the common git dir for a
 * linked worktree, which is where git reads `info/exclude` from. */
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

/** Writes `files` as the folder `root`, never over anything already there. The files go to a
 * dot-named sibling first and are renamed into place, so a failed write leaves no half a draft
 * for the next `rvw check` to report problems in. */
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

/** Writes `files` as the draft at `root` in place of the one there, which is moved aside first and
 * put back when the write fails, so a failure leaves the earlier draft where it was. */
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
    // Left behind, dot-named beside the new draft: the earlier one was emitted, so nothing is lost.
  }
  return { ok: true };
}

/** The dotfile `rvw emit` leaves in the draft it wrote a review from. Dot-named, so the name grammar
 * passes over it (`classifyPath`) and the draft's digest leaves it out. */
export const EMITTED_STAMP = ".emitted.json";

/** The review written from the draft, and `digestOf` the draft's files as they were read for it,
 * which leaves `review.json` out: the range it holds is the review's own, so a `--repin` after the
 * emit loses nothing the review does not keep. */
const EmittedStamp = z.strictObject({
  digest: z.string(),
  out: z.string().refine((path) => isAbsolute(path)),
});

/** Records in the draft at `root` that `files` were emitted as the review at `out`. */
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

/** What is at a draft's place before `rvw init` writes one there. */
export type ExistingDraft =
  | { readonly kind: "none" }
  /** A draft whose files are the ones emitted as the review at `out`, which is still there. */
  | { readonly kind: "emitted"; readonly out: string }
  /** Anything else: a draft never emitted, edited since, or whose review is gone. */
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

/** A draft folder opened to add to: where it is, its files as they are, its pins. */
export type OpenedDraft = {
  readonly root: string;
  readonly files: ReviewFiles;
  readonly reviewJson: DraftReviewJson;
};

/** Why a folder could not be added to: it does not read (`error` says why), its `review.json` is
 * missing or unreadable, or it is a written review rather than a draft. The callers phrase the last
 * two, because what to do next depends on how the folder was named. */
export type DraftOpen =
  | { ok: true; draft: OpenedDraft }
  | { ok: false; why: "unreadable"; error: CliError }
  | { ok: false; why: "noReviewJson" | "written" };

/** The draft at `root`, read for what adding to it needs: its files and its pins. Only its
 * `review.json` is judged — a draft `rvw init` just wrote has no title yet, and adding findings is
 * how it gets the rest, so `rvw add` and `rvw carry --into` both open it this way and leave the
 * other files to `check`. */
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

/** A folder's `review.json` bytes read as a draft's: absent or unreadable is `noReviewJson`, a
 * sealed review's is `written`. */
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

/** The draft the checkout `cwd` (or `repo`) stands in holds, read for its range alone. */
export type DraftInCheckout =
  /** Not in a checkout, or no `.rvw/review/review.json` at its toplevel. */
  | { readonly kind: "none" }
  | { readonly kind: "draft"; readonly reviewJson: DraftReviewJson }
  /** A `review.json` is there and is not a draft's: it claims the place and names no range. */
  | { readonly kind: "unreadable"; readonly error: CliError };

/** The draft at `.rvw/review/` under the toplevel of `repo` (or `cwd`), its `review.json` read and
 * nothing else — unlike `openDraft`, which reads the whole folder to add to it. `rvw diff` asks
 * this so that, with no range flag, it prints the range the draft pins rather than a fork point
 * of its own. */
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

/** Writes one new file of the draft at `root`. `replace` false refuses a file already there
 * (`wx`), which also holds against another writer that took the name since the folder was read. */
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

/** Writes `files` into the draft at `root` as new files, all or none: every path is checked free
 * first, so a name already taken refuses the whole set before a byte is written, and a write that
 * fails partway (a full disk, another writer taking a name since the check) removes the files this
 * call wrote, so the draft is left as it was rather than holding half of what was asked. */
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
