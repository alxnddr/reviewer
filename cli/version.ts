import { fileURLToPath } from "node:url";
import { version } from "../package.json";

export const VERSION: string = version;

export function bundlePath(): string {
  return fileURLToPath(import.meta.url);
}

export function versionLine(): string {
  return `${VERSION} (${bundlePath()})`;
}
