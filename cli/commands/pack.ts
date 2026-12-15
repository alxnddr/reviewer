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
import { outInsideReview } from "../out-path";
import { writtenOrError } from "../review-write";
import { sourceError } from "../source-error";

type PackFlags = JsonFlags & { readonly out?: string };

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
