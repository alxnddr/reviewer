import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { errorMessage } from "../src/shared/errors";
import { REVIEW_JSON } from "../src/shared/review-files/names";
import {
  isDraft,
  readReviewJson,
  type DraftReviewJson,
} from "../src/shared/review-files/review-json";
import { draftReviewJsonText } from "./draft-write";
import type { CliError } from "./errors";
import { capturePatch, git, shortSha } from "./git";

type Pinned = DraftReviewJson["pinned"];

type PinCheck =
  | { readonly ok: true; readonly base: string; readonly head: string }
  | { readonly ok: false; readonly error: CliError };

type PinEnd = {
  readonly end: "base" | "head";
  readonly ref: string;
  readonly pinned: string;
  readonly now: string | null;
};

function resolvedEnds(env: NodeJS.ProcessEnv, draft: DraftReviewJson): readonly [PinEnd, PinEnd] {
  const at = (end: PinEnd["end"], ref: string, pinned: string): PinEnd => ({
    end,
    ref,
    pinned,
    now: resolveCommit(env, draft.repo, ref),
  });
  return [at("base", draft.base, draft.pinned.base), at("head", draft.head, draft.pinned.head)];
}

function movedMessage({ end, ref, pinned, now }: PinEnd): string {
  return now === null
    ? `the draft pins ${end} ${ref} at ${shortSha(pinned)}, and ${ref} no longer resolves — rvw init --repin --${end} ${pinned} keeps reviewing the pinned commit, or --repin --${end} <ref> moves the draft onto another ref; its files are kept either way`
    : `the draft pins ${end} ${ref} at ${shortSha(pinned)}, and ${ref} is now at ${shortSha(now)} — run rvw init --repin to review the commit it names now`;
}

export function checkPins(env: NodeJS.ProcessEnv, draft: DraftReviewJson): PinCheck {
  const moved = resolvedEnds(env, draft).find((end) => end.now !== end.pinned);
  if (moved !== undefined) {
    return { ok: false, error: { code: "pinMoved", message: movedMessage(moved) } };
  }
  return { ok: true, base: draft.pinned.base, head: draft.pinned.head };
}

type PinnedPatch =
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

type PinsNow = { ok: true; pinned: Pinned } | { ok: false; error: CliError };

function pinsNow(env: NodeJS.ProcessEnv, draft: DraftReviewJson): PinsNow {
  const [base, head] = resolvedEnds(env, draft);
  if (base.now === null || head.now === null) {
    const lost = base.now === null ? base : head;
    return {
      ok: false,
      error: {
        code: "badRef",
        message: `the draft's ${lost.end} ${lost.ref} names no commit in ${draft.repo} now — rvw init --repin --${lost.end} ${lost.pinned} keeps reviewing the commit it was pinned at, or --repin --${lost.end} <ref> names one that resolves; the draft's files are kept`,
      },
    };
  }
  return { ok: true, pinned: { base: base.now, head: head.now } };
}

export function resolveCommit(env: NodeJS.ProcessEnv, repo: string, ref: string): string | null {
  const resolved = git(env, repo, {
    subcommand: "rev-parse",
    args: ["--verify", `${ref}^{commit}`],
  });
  return resolved.ok ? resolved.stdout.trim() : null;
}

export function pinnedLine(pinned: Pinned): string {
  return `pinned: base ${shortSha(pinned.base)}, head ${shortSha(pinned.head)}`;
}

export type RepinRefs = { readonly base: string | undefined; readonly head: string | undefined };

type Repinned = { ok: true; draft: DraftReviewJson } | { ok: false; error: CliError };

export function repinDraft(env: NodeJS.ProcessEnv, root: string, refs: RepinRefs): Repinned {
  const path = join(root, REVIEW_JSON);
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    return {
      ok: false,
      error: {
        code: "noDraft",
        message: `no draft to re-pin at ${root}: ${errorMessage(error)} — run rvw init`,
      },
    };
  }
  const read = readReviewJson(text, "strict");
  if (!read.ok || !isDraft(read.reviewJson)) {
    return {
      ok: false,
      error: {
        code: "noDraft",
        message: `${path} is not a draft's review.json (rvw writes it; run rvw check to see why), so there is nothing to re-pin`,
      },
    };
  }
  const moved: DraftReviewJson = {
    ...read.reviewJson,
    base: refs.base ?? read.reviewJson.base,
    head: refs.head ?? read.reviewJson.head,
  };
  const now = pinsNow(env, moved);
  if (!now.ok) {
    return now;
  }
  const draft: DraftReviewJson = { ...moved, pinned: now.pinned };
  try {
    writeFileSync(path, draftReviewJsonText(draft));
  } catch (error) {
    return {
      ok: false,
      error: { code: "writeFailed", message: `cannot write ${path}: ${errorMessage(error)}` },
    };
  }
  return { ok: true, draft };
}
