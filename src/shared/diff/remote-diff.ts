import { absentAtHead } from "../postable-comment";
import type { AnchorSpan } from "../review";
import { hunksCoverRange } from "./anchor";
import { unquoteGitPath } from "./git-path";
import { filesByAnchorPath, type PatchFile } from "./patch";
import type { HunkGeometry } from "./walk";

export type IdentifiedAnchor = AnchorSpan & { id: string };

export type DiffGeometry = ReadonlyMap<string, readonly HunkGeometry[]>;

export function diffGeometry(files: readonly PatchFile[]): DiffGeometry {
  const geometry = new Map<string, readonly HunkGeometry[]>();
  for (const [name, file] of filesByAnchorPath(files)) {
    geometry.set(
      unquoteGitPath(name),
      file.fileDiff.hunks.map(({ additionStart, additionCount, deletionStart, deletionCount }) => ({
        additionStart,
        additionCount,
        deletionStart,
        deletionCount,
      })),
    );
  }
  return geometry;
}

export function placesOnDiff(anchor: AnchorSpan, geometry: DiffGeometry): boolean {
  return hunksCoverRange(geometry.get(unquoteGitPath(anchor.file)) ?? [], anchor);
}

export function anchorsOutsideDiff(
  anchors: readonly IdentifiedAnchor[],
  geometry: DiffGeometry,
): string[] {
  return anchors.filter((anchor) => !placesOnDiff(anchor, geometry)).map((anchor) => anchor.id);
}

export type RemoteDiffIndex = {
  geometry: DiffGeometry;
  paths: ReadonlyMap<string, string>;
  absentAtHead: ReadonlySet<string>;
};

export function remoteDiffIndex(files: readonly PatchFile[]): RemoteDiffIndex {
  const paths = new Map<string, string>();
  for (const [name, file] of filesByAnchorPath(files)) {
    paths.set(unquoteGitPath(name), unquoteGitPath(file.path));
  }
  return {
    geometry: diffGeometry(files),
    paths,
    absentAtHead: new Set([...absentAtHead(files)].map((name) => unquoteGitPath(name))),
  };
}

export function remotePath(
  anchor: Pick<AnchorSpan, "file">,
  index: RemoteDiffIndex,
): string | null {
  return index.paths.get(unquoteGitPath(anchor.file)) ?? null;
}
