import { placeSpelling, rangeItemSpelling } from "../markdown";
import type { ReviewArtifact, ReviewComment, ReviewLayerInput } from "../review";
import { rangesYaml, yamlLines } from "./front-matter";
import {
  appendedNames,
  FINDING_SLUG,
  findingNameText,
  FINDINGS_DIR,
  INDEX_MD,
  LAYER_SLUG,
  LAYERS_DIR,
  numberedNames,
  PATCH_DIFF,
  REVIEW_JSON,
  REVIEW_MD,
  type ReviewFiles,
} from "./names";
import { REVIEW_FORMAT, type SealedReviewJson } from "./review-json";
import { encodeText, markdownFile, wholeTextFile } from "./text";

// A review → the files of its folder: the inverse of `reviewFromFiles`, and the one writer behind
// `rvw emit`, `rvw unpack`, the app's Export and the legacy converter (a `.reviewer.json` is read
// by `parseArtifactTolerantly` and arrives here through `legacy.ts`, which re-nests layers past
// `MAX_LAYER_DEPTH` the way the app draws them).
//
// Deterministic and byte-stable: the same review always gives the same paths and the same bytes,
// in the same order, so a folder can be compared, zipped to identical bytes and hashed. Names come
// from `numberedNames`; front matter from `yamlLines` and `rangesYaml`, which write only what the
// reader reads back as the same strings; texts from `markdownFile` and `wholeTextFile`, which add
// the one final newline the reader takes off.
//
// `review.json` is written sealed and without a digest: the digest is sha256 over `digestInput`,
// and hashing belongs to the node shells, which add it.
//
// What reads back: every review the schema admits, except where the folder refuses rather than
// guesses. A text holding a carriage return or a lone surrogate, a text starting with a byte order
// mark, or layers nested past `MAX_LAYER_DEPTH` are written as they are, and `reviewFromFiles`
// refuses the folder with a located problem; it never reads back a different review. The one
// exception is a range path holding `:<lines> | ` (`markdown.ts`'s `readRangeItem` says why).

export function filesOfArtifact(artifact: ReviewArtifact): ReviewFiles {
  const files = new Map<string, Uint8Array>();
  const put = (path: string, text: string): void => {
    files.set(path, encodeText(text));
  };
  const { repo, base, head, reviewedHead, pr } = artifact;
  put(
    REVIEW_JSON,
    sealedReviewJsonText({
      format: REVIEW_FORMAT,
      repo,
      base,
      head,
      ...(reviewedHead === undefined ? {} : { reviewedHead }),
      ...(pr === undefined ? {} : { pr }),
    }),
  );
  const { overview } = artifact;
  if (overview !== undefined) {
    const yaml = yamlLines([
      ["title", overview.title],
      ["verdict", overview.verdict],
      ["because", overview.because],
      ["about", overview.about],
    ]);
    put(REVIEW_MD, markdownFile(yaml, overview.body));
  }
  if (artifact.patch !== undefined) {
    put(PATCH_DIFF, artifact.patch);
  }
  writeLayers(artifact.layers, LAYERS_DIR, put);
  const names = numberedNames(
    artifact.comments.map((comment) => findingNameText(comment.body)),
    FINDING_SLUG,
  );
  artifact.comments.forEach((comment, index) => {
    writeFinding(comment, `${FINDINGS_DIR}/${names[index] ?? ""}`, put);
  });
  return files;
}

/** What `addedFindingFiles` gives: the files and the stem each comment was written under, in
 * order; or the last finding no prefix can follow. */
export type AddedFindings =
  | { ok: true; files: ReviewFiles; stems: string[] }
  | { ok: false; after: string };

/** `comments` as new finding files of a folder whose findings are `stems` (`findingStems`): named
 * by `appendedNames`, as `rvw add finding` names one, the texts `filesOfArtifact` would write.
 * The folder's own files are never among them, so a caller that writes these without replacing
 * anything adds to a draft and changes nothing in it. */
export function addedFindingFiles(
  comments: readonly ReviewComment[],
  stems: readonly string[],
): AddedFindings {
  const named = appendedNames(
    stems,
    comments.map((comment) => findingNameText(comment.body)),
    FINDING_SLUG,
  );
  if (!named.ok) {
    return named;
  }
  const files = new Map<string, Uint8Array>();
  comments.forEach((comment, index) => {
    writeFinding(comment, `${FINDINGS_DIR}/${named.names[index] ?? ""}`, (path, text) => {
      files.set(path, encodeText(text));
    });
  });
  return { ok: true, files, stems: named.names };
}

type Put = (path: string, text: string) => void;

/** A sealed `review.json`, keys in one order, the digest last. `pr`'s keys are sorted, so two
 * equal pull requests built in a different key order write the same bytes. The one writer of the
 * file: `filesOfArtifact` writes it without a digest, and the node shell that seals a folder
 * (`shared/node/review-store/write.ts`) writes it again with one. */
export function sealedReviewJsonText(json: SealedReviewJson): string {
  const { repo, base, head, reviewedHead, pr, digest } = json;
  const ordered = {
    format: REVIEW_FORMAT,
    repo,
    base,
    head,
    ...(reviewedHead === undefined ? {} : { reviewedHead }),
    ...(pr === undefined
      ? {}
      : { pr: Object.fromEntries(Object.entries(pr).toSorted(([a], [b]) => (a < b ? -1 : 1))) }),
    ...(digest === undefined ? {} : { digest }),
  };
  return `${JSON.stringify(ordered, null, 2)}\n`;
}

function writeLayers(layers: readonly ReviewLayerInput[], folder: string, put: Put): void {
  const names = numberedNames(
    layers.map((layer) => layer.label),
    LAYER_SLUG,
  );
  layers.forEach((layer, index) => {
    const name = `${folder}/${names[index] ?? ""}`;
    if (layer.children.length === 0) {
      put(`${name}.md`, layerText(layer));
      return;
    }
    put(`${name}/${INDEX_MD}`, layerText(layer));
    writeLayers(layer.children, name, put);
  });
}

function layerText(layer: ReviewLayerInput): string {
  const yaml =
    yamlLines([
      ["label", layer.label],
      ["summary", layer.summary],
      ["skim", layer.skim === true ? "true" : undefined],
    ]) + rangesYaml(layer.ranges.map(rangeItemSpelling));
  return markdownFile(yaml, layer.description);
}

function writeFinding(comment: ReviewComment, stem: string, put: Put): void {
  const yaml = yamlLines([
    ["at", placeSpelling(comment)],
    ["severity", comment.severity],
    ["tag", comment.tag],
  ]);
  put(`${stem}.md`, markdownFile(yaml, comment.body));
  if (comment.evidence !== undefined) {
    put(`${stem}.evidence.md`, wholeTextFile(comment.evidence));
  }
  if (comment.postable !== undefined) {
    put(`${stem}.postable.md`, wholeTextFile(comment.postable));
  }
}
