import { classifyPath, REVIEW_JSON, type ReviewFiles } from "./names";
import { encodeText } from "./text";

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

// Each part is length-prefixed so no two sets of files give the same input.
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
