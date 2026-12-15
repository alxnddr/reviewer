import type { ReviewComment } from "./review";

export function fnv1a(input: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < input.length; index += 1) {
    // oxlint-disable-next-line unicorn/prefer-code-point -- FNV-1a folds fixed-width units and this loop is indexed by `input.length` (UTF-16 units); `codePointAt` would change every hash
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  // oxlint-disable-next-line unicorn/prefer-math-trunc -- `>>> 0` is the uint32 coercion FNV-1a ends on; `Math.trunc` would leave the sign bit and return a negative
  return hash >>> 0;
}

export type FingerprintedComment = Pick<
  ReviewComment,
  "file" | "side" | "startLine" | "endLine" | "body"
>;

// Persisted as the key of every reader mark and discard: changing the hashed text drops them all.
export function commentFingerprint(comment: FingerprintedComment): string {
  const { file, side, startLine, endLine, body } = comment;
  return fnv1a(`${file}|${side}|${startLine}|${endLine}|${body}`).toString(16).padStart(8, "0");
}
