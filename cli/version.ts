import { fileURLToPath } from "node:url";
// Named import so the bundler inlines this one field, not package.json's dependency list.
import { version } from "../package.json";

export const VERSION: string = version;

export function bundlePath(): string {
  return fileURLToPath(import.meta.url);
}

export function versionLine(): string {
  return `${VERSION} (${bundlePath()})`;
}
