import { resolve } from "node:path";
import { buildCommand } from "@stricli/core";
import { REVIEW_JSON } from "../../src/shared/review-files/names";
import { readReviewJson, isDraft } from "../../src/shared/review-files/review-json";
import { decodeText } from "../../src/shared/review-files/text";
import { reviewKindOf, reviewSuffix } from "../../src/shared/review-kind";
import { readReviewSource } from "../../src/shared/node/review-store/read";
import { digestOf, writeReviewZip } from "../../src/shared/node/review-store/write";
import { EXIT_PROBLEMS, EXIT_READY, type LocalContext } from "../context";
import { jsonLayout, PRETTY_FLAG, writeCannotRun, writeJson, type JsonFlags } from "../errors";
import { outInsideReview, sourceError } from "../review-source";
import { writtenOrError } from "./emit";

// `rvw pack` — a sealed `.reviewer` folder as one `.reviewer.zip` file to send. The zip holds the
// folder's files byte for byte (`writeReviewZip`: one top folder, entries sorted, a fixed time, so
// one review always zips to the same bytes), so the digest `rvw emit` sealed it with still holds.
//
// It packs only what rvw sealed: a folder whose files no longer match its digest was edited since,
// and a zip of it would arrive looking like rvw's work. That is a review problem (exit 1), and the
// way through is the one that gates the edit — `rvw unpack --draft`, then `rvw emit --zip` — not a
// flag here. A `--force` was considered and left out: the digest is the one thing that tells a
// reader the review is what the gate passed, and a pack that could re-seal an edit would make it
// mean nothing. A folder with no digest is refused the same way (nothing says what it holds was
// gated), and so is a draft, which is not a review yet.

type PackFlags = JsonFlags & { readonly out?: string };

/** Why a folder is not packed: edited since it was sealed, never sealed, or a draft. */
type Unsealed = "edited" | "noDigest" | "draft";

const UNSEALED: { readonly [K in Unsealed]: string } = {
  edited:
    "was edited since rvw sealed it: its files no longer match the digest in review.json — rvw unpack --draft it and rvw emit --zip, so the edit is gated",
  noDigest:
    "has no digest in review.json, so nothing says its files are what rvw wrote — rvw unpack --draft it and rvw emit --zip",
  draft: "is a draft — rvw emit --zip writes it as a zip once it passes",
};

export const packCommand = buildCommand<PackFlags, [string], LocalContext>({
  docs: {
    brief: "A sealed .reviewer folder as one .reviewer.zip file to send",
    fullDescription: [
      "Writes x.reviewer.zip beside x.reviewer (or at --out, ending .reviewer.zip) holding the",
      "folder's files byte for byte, so the digest rvw emit sealed it with still holds. A folder",
      "edited since it was sealed — its files no longer match its digest — is refused (exit 1), as",
      "is one with no digest or a draft: rvw unpack --draft and rvw emit --zip gate the edit and zip",
      "the result. An existing destination, or one inside a review folder, is refused (exit 2).",
    ].join("\n"),
    customUsage: ["change.reviewer", "change.reviewer --out /tmp/change.reviewer.zip"],
  },
  parameters: {
    flags: {
      out: {
        kind: "parsed",
        placeholder: "path",
        parse: String,
        brief: "Where to write the zip (ending .reviewer.zip); default beside the folder",
        optional: true,
      },
      json: { kind: "boolean", brief: "Report what was written as JSON on stdout", optional: true },
      pretty: PRETTY_FLAG,
    },
    positional: {
      kind: "tuple",
      parameters: [{ brief: "The sealed .reviewer folder", parse: String, placeholder: "review" }],
    },
  },
  async func(this: LocalContext, flags: PackFlags, folder: string): Promise<void> {
    const layout = jsonLayout(flags);
    const path = resolve(this.cwd, folder);
    if (reviewKindOf(path) !== "folder") {
      writeCannotRun(this, layout, {
        code: "badArtifactPath",
        message: `${path} is not a .reviewer folder — rvw pack zips one`,
      });
      return;
    }
    const source = await readReviewSource(path);
    if (!source.ok) {
      writeCannotRun(this, layout, sourceError(path, source));
      return;
    }
    if (source.kind === "json") {
      // A name ending `.reviewer` is a folder by `reviewKindOf`; the shell read it as one.
      writeCannotRun(this, layout, {
        code: "internal",
        message: `${path} read as JSON — this is a bug`,
      });
      return;
    }
    const unsealed = unsealedReason(source.files);
    if (unsealed !== null) {
      this.process.exitCode = EXIT_PROBLEMS;
      if (layout === null) {
        this.process.stderr.write(`${path} ${UNSEALED[unsealed]}\n`);
      } else {
        writeJson(this, { ok: false, path, problem: unsealed }, layout);
      }
      return;
    }
    const out = resolve(this.cwd, flags.out ?? `${path.replace(/\/+$/u, "")}.zip`);
    if (reviewKindOf(out) !== "zip") {
      writeCannotRun(this, layout, {
        code: "badArtifactPath",
        message: `--out must end with ${reviewSuffix("zip")}`,
      });
      return;
    }
    // A zip inside the sealed folder it packs, or another review's, is a file that folder's
    // grammar has no place for: the next `check` of it fails.
    const inside = outInsideReview(out);
    if (inside !== null) {
      writeCannotRun(this, layout, inside);
      return;
    }
    const written = writtenOrError(out, await writeReviewZip(out, source.files));
    if (!written.ok) {
      writeCannotRun(this, layout, written.error);
      return;
    }
    this.process.exitCode = EXIT_READY;
    if (layout === null) {
      this.process.stdout.write(`${out}: written — the digest still holds\n`);
    } else {
      writeJson(this, { ok: true, out }, layout);
    }
  },
});

/** Whether the folder is what rvw sealed, or why not. A `review.json` that does not read at all is
 * reported as no digest: nothing says what the files are. */
function unsealedReason(files: ReadonlyMap<string, Uint8Array>): Unsealed | null {
  const bytes = files.get(REVIEW_JSON);
  const decoded = bytes === undefined ? null : decodeText(REVIEW_JSON, bytes, "json");
  const read = decoded?.ok === true ? readReviewJson(decoded.text, "tolerant") : null;
  if (read === null || !read.ok) {
    return "noDigest";
  }
  if (isDraft(read.reviewJson)) {
    return "draft";
  }
  const { digest } = read.reviewJson;
  if (digest === undefined) {
    return "noDigest";
  }
  return digest === digestOf(files) ? null : "edited";
}
