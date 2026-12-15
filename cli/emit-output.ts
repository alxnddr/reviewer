import { join, resolve } from "node:path";
import { reviewKindOf, type ReviewKind } from "../src/shared/review-kind";
import { reviewFileName, reviewsDir } from "../src/shared/node/reviews-dir";
import type { LocalContext } from "./context";
import type { CliError } from "./errors";

type OutputFlags = {
  readonly out?: string;
  readonly format?: ReviewKind;
  readonly zip?: boolean;
};

type Output = { ok: true; kind: ReviewKind } | { ok: false; error: CliError };

export function outputOf(flags: OutputFlags): Output {
  if (flags.zip === true && flags.format !== undefined && flags.format !== "zip") {
    return conflict(`--zip and --format ${flags.format} ask for two forms — drop one`);
  }
  const asked = flags.zip === true ? "zip" : (flags.format ?? null);
  if (flags.out === undefined) {
    return { ok: true, kind: asked ?? "folder" };
  }
  const named = reviewKindOf(flags.out);
  if (named === null) {
    return {
      ok: false,
      error: {
        code: "badArtifactPath",
        message:
          "--out must end with .reviewer (a folder) or .reviewer.zip so the review can be opened",
      },
    };
  }
  if (asked !== null && asked !== named) {
    return conflict(`--out ${flags.out} is a ${named} and the flags ask for a ${asked} — drop one`);
  }
  return { ok: true, kind: named };
}

function conflict(message: string): Output {
  return { ok: false, error: { code: "flagConflict", message } };
}

type OutPathAsk = {
  readonly out: string | undefined;
  readonly range: { readonly repoPath: string; readonly base: string; readonly head: string };
  readonly stamp: number;
  readonly kind: ReviewKind;
};

export function outPathFor(context: LocalContext, { out, range, stamp, kind }: OutPathAsk): string {
  if (out !== undefined) {
    return resolve(context.cwd, out);
  }
  const name = reviewFileName(range, stamp, kind);
  return resolve(context.cwd, join(reviewsDir(context.env, context.home), name));
}
