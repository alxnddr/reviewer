import { lstat, mkdir, realpath } from "node:fs/promises";
import { isAbsolute, relative, sep } from "node:path";

export function isInside(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel.length > 0 && !rel.startsWith("..") && !isAbsolute(rel);
}

export function isLevelsInside(root: string, directory: string, levels: number): boolean {
  return isInside(root, directory) && relative(root, directory).split(sep).length === levels;
}

export async function pathExists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch {
    return false;
  }
}

export async function realPath(path: string): Promise<string | null> {
  try {
    return await realpath(path);
  } catch {
    return null;
  }
}

export function madeAndResolved(dir: string): () => Promise<string> {
  let made: Promise<string> | null = null;
  return () => {
    made ??= mkdir(dir, { recursive: true }).then(() => realpath(dir));
    made.catch(() => {
      made = null;
    });
    return made;
  };
}
