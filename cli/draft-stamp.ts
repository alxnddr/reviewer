import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import * as z from "zod";
import { errorMessage } from "../src/shared/errors";
import { readFolder } from "../src/shared/node/review-store/folder";
import { digestOf } from "../src/shared/node/review-store/write";
import type { ReviewFiles } from "../src/shared/review-files/names";
import type { CliError } from "./errors";

const EMITTED_STAMP = ".emitted.json";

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

type ExistingDraft =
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
