import { existsSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import type { AnchorSpan, ReviewComment } from "../src/shared/review";
import { namePrefix, REVIEW_JSON } from "../src/shared/review-files/names";
import { addedFindingFiles } from "../src/shared/review-files/write";
import type { CarriedFinding, WrittenFinding } from "./carry-text";
import { openDraftAs, type OpenedDraft } from "./draft";
import { writeNewDraftFiles } from "./draft-write";
import type { CliError } from "./errors";

export type DraftTarget = { readonly root: string; readonly findingStems: readonly string[] };

type KeptFinding = { readonly was: string; readonly comment: ReviewComment };

export async function intoDraft(
  cwd: string,
  into: string,
): Promise<{ ok: true; draft: OpenedDraft } | { ok: false; error: CliError }> {
  const name = "name the draft rvw init wrote, .rvw/review in the checkout";
  let root: string;
  try {
    // realpath first: macOS /tmp is a symlink and the folder reader refuses links.
    root = realpathSync(resolve(cwd, into));
  } catch {
    return {
      ok: false,
      error: { code: "badArtifactPath", message: `--into ${into}: no such folder — ${name}` },
    };
  }
  if (!existsSync(join(root, REVIEW_JSON))) {
    return {
      ok: false,
      error: {
        code: "badArtifactPath",
        message: `--into ${into} is not a draft: it holds no ${REVIEW_JSON} — ${name}`,
      },
    };
  }
  return await openDraftAs(root, into, {
    code: "badArtifactPath",
    message: `--into ${into} is not a draft: its ${REVIEW_JSON} does not read as one — ${name}`,
  });
}

type Written =
  | { readonly ok: true; readonly written: readonly WrittenFinding[] }
  | { readonly ok: false; readonly error: CliError };

export function writeInto(draft: DraftTarget, carried: readonly CarriedFinding[]): Written {
  const kept: KeptFinding[] = carried.flatMap(({ id, comment, carried: outcome }) =>
    outcome.status === "gone" ? [] : [{ was: id, comment: placedAt(comment, outcome.to) }],
  );
  const added = addedFindingFiles(
    kept.map((finding) => finding.comment),
    draft.findingStems,
  );
  if (!added.ok) {
    return {
      ok: false,
      error: {
        code: "writeFailed",
        message: `${draft.root} has a finding named ${added.after}, numbered past any next id — renumber it`,
      },
    };
  }
  const written = writeNewDraftFiles(draft.root, added.files);
  if (!written.ok) {
    return written;
  }
  return {
    ok: true,
    written: kept.map((finding, index) => ({
      id: namePrefix(added.stems[index] ?? ""),
      was: finding.was,
    })),
  };
}

function placedAt(comment: ReviewComment, to: AnchorSpan): ReviewComment {
  return { ...comment, file: to.file, side: to.side, startLine: to.startLine, endLine: to.endLine };
}
