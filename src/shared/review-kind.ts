import { baseName } from "./path-name";

export type ReviewKind = "folder" | "zip";

export function reviewSuffix(kind: ReviewKind): string {
  switch (kind) {
    case "folder":
      return ".reviewer";
    case "zip":
      return ".reviewer.zip";
  }
}

const KINDS: readonly ReviewKind[] = ["zip", "folder"];

export function reviewKindOf(path: string): ReviewKind | null {
  const trimmed = path.replace(/\/+$/u, "");
  const name = baseName(trimmed);
  return (
    KINDS.find((kind) => {
      const suffix = reviewSuffix(kind);
      return name.length > suffix.length && name.endsWith(suffix);
    }) ?? null
  );
}
