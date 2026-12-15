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

export type AddedFindings =
  | { ok: true; files: ReviewFiles; stems: string[] }
  | { ok: false; after: string };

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

export function sealedReviewJsonText(json: SealedReviewJson): string {
  const { repo, base, head, reviewedHead, pr, digest } = json;
  // pr's keys sorted so equal pull requests serialize to the same bytes.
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
