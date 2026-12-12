import { classifyPath, REVIEW_JSON, type ReviewFiles } from "./names";
import { encodeText } from "./text";

// The bytes a review folder's digest is taken over: every file but `review.json` (which holds the
// digest) and the ignored ones (`.DS_Store`, `__MACOSX/`, which Finder and Compress add to anyone's
// folder), sorted by path, each as its path's length and bytes and then its content's length and
// bytes. Lengths make the sequence unambiguous: no two different sets of files give the same bytes,
// whatever their names hold. Sorting makes it independent of the order a shell found the files in,
// so the same review as a folder and as a zip has the same digest.
//
// Only the input lives here: `shared/` is node-free, and sha256 is the node shells' to take
// (`node:crypto` in the CLI and main). An unknown file is part of the input, so a file someone
// added to a sealed review makes it read as edited.

/** Bytes of each length field: an unsigned 64-bit big-endian integer. */
const LENGTH_BYTES = 8;

type DigestEntry = { name: Uint8Array; bytes: Uint8Array };

function compareBytes(a: Uint8Array, b: Uint8Array): number {
  const length = Math.min(a.length, b.length);
  for (let index = 0; index < length; index += 1) {
    const difference = (a[index] ?? 0) - (b[index] ?? 0);
    if (difference !== 0) {
      return difference;
    }
  }
  return a.length - b.length;
}

export function digestInput(files: ReviewFiles): Uint8Array {
  const entries: DigestEntry[] = [...files]
    .filter(([path]) => path !== REVIEW_JSON && classifyPath(path).kind !== "ignored")
    .map(([path, bytes]) => ({ name: encodeText(path), bytes }))
    .toSorted((a, b) => compareBytes(a.name, b.name));
  const total = entries.reduce(
    (sum, entry) => sum + 2 * LENGTH_BYTES + entry.name.length + entry.bytes.length,
    0,
  );
  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  let offset = 0;
  for (const entry of entries) {
    for (const part of [entry.name, entry.bytes]) {
      view.setBigUint64(offset, BigInt(part.length));
      offset += LENGTH_BYTES;
      out.set(part, offset);
      offset += part.length;
    }
  }
  return out;
}
